import errno
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.contrib.staticfiles.storage import staticfiles_storage
from django.http import FileResponse, HttpResponse, HttpResponseNotModified, JsonResponse
from django.test import SimpleTestCase
from django.urls import reverse
from lxml import html

from usep_app import settings_app

LOGGER = 'usep_app.search_experimental'


class ExperimentalSearchTest(SimpleTestCase):
    def setUp(self) -> None:
        """
        Uses a temporary search file and checks that neither view calls Solr or loads remote labels.
        Called by: Django's test runner.
        """
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.index = Path(folder.name) / 'catalog.json'
        self.index_url = reverse('search_experimental_index_url')
        path = patch.object(settings_app, 'LUNR_INDEX_PATH', str(self.index))
        path.start()
        self.addCleanup(path.stop)
        requests = patch('usep_app.models.requests.get')
        get = requests.start()
        self.addCleanup(requests.stop)
        self.addCleanup(get.assert_not_called)

    def test_page_uses_site_navigation_and_loads_data_separately(self) -> None:
        """
        Checks that the new page links to the existing search and uses its own scripts and data URL.
        """
        response = self.client.get(reverse('search_experimental_url'))
        self.assertTemplateUsed(response, 'usep_templates/base.html')
        self.assertContains(response, f'href="{reverse("search_url")}"')
        self.assertContains(response, 'Advanced Search')
        self.assertContains(response, 'usep/js/lunr-2.3.9.min.js')
        self.assertContains(response, 'usep/js/search_experimental.js')
        self.assertContains(response, f'data-index-url="{self.index_url}"')
        self.assertNotContains(response, str(self.index))

    def test_page_preloads_the_index_once(self) -> None:
        """
        Checks that the page preloads the same URL the form fetches for both static and Django-served files.
        """
        for static_root in (self.index.parent, self.index.parent / 'static'):
            with self.subTest(static_root=static_root), self.settings(STATIC_ROOT=static_root, STATIC_URL='/assets/'):
                response = self.client.get(reverse('search_experimental_url'))
                assert isinstance(response, HttpResponse)
                page = html.fromstring(response.content)
                index_url = page.get_element_by_id('searchform').attrib['data-index-url']
                preloads = page.xpath('//head/link[@rel="preload" and @as="fetch" and @crossorigin="anonymous"]/@href')
                self.assertEqual(preloads, [index_url])

    def test_page_uses_static_url_for_index_under_static_root(self) -> None:
        """
        Checks that absolute and relative paths use the configured static URL and preserve subdirectories.
        """
        folder = self.index.parent
        relative = Path('static/search/usep search.json')
        (folder / relative).parent.mkdir(parents=True)
        with self.settings(BASE_DIR=folder / 'project', STATIC_ROOT=folder / 'static', STATIC_URL='/assets/'):
            for filename in (folder / relative, relative):
                with self.subTest(filename=filename), patch.object(settings_app, 'LUNR_INDEX_PATH', str(filename)):
                    with self.assertLogs(LOGGER, level='DEBUG') as logs:
                        response = self.client.get(reverse('search_experimental_url'))
                    messages = '\n'.join(logs.output)
                    self.assertIn(f'USEPWEB__LUNR_INDEX_PATH, ``{filename}``', messages)
                    self.assertIn(f'resolved index_path, ``{(folder / relative).resolve()}``', messages)
                    self.assertIn(f'resolved static_root, ``{(folder / "static").resolve()}``', messages)
                    self.assertIn('is_file, ``False``, parent_is_dir, ``True``', messages)
                    self.assertIn('Using static URL', messages)
                    self.assertIn('index_url, ``/assets/search/usep%20search.json``', messages)
                    self.assertContains(response, 'data-index-url="/assets/search/usep%20search.json"')
                    self.assertNotContains(response, str(folder))

    def test_page_uses_django_url_for_index_outside_static_root(self) -> None:
        """
        Checks that a similar folder name or a path leaving the static directory keeps the Django URL.
        """
        folder = self.index.parent
        with self.settings(BASE_DIR=folder / 'project', STATIC_ROOT=folder / 'static'):
            for filename in ('static-backup/catalog.json', 'static/../catalog.json', None):
                with self.subTest(filename=filename), patch.object(settings_app, 'LUNR_INDEX_PATH', filename):
                    with self.assertLogs(LOGGER, level='DEBUG') as logs:
                        response = self.client.get(reverse('search_experimental_url'))
                    messages = '\n'.join(logs.output)
                    self.assertIn('outside STATIC_ROOT' if filename else 'unset or empty', messages)
                    self.assertIn(f'index_url, ``{self.index_url}``', messages)
                    self.assertContains(response, f'data-index-url="{self.index_url}"')
                    self.assertNotContains(response, str(folder))

    def test_thumbnail_sources(self) -> None:
        """
        Checks that image filenames and missing images use the same locations as regular search.
        """
        fallback = staticfiles_storage.url('usep/images/NoImageAvailable.jpg')
        for base in ('/catalog-images', '/catalog-images/'):
            with self.subTest(base=base), patch.object(settings_app, 'INSCRIPTIONS_URL_SEGMENT', base):
                response = self.client.get(reverse('search_experimental_url'))
                self.assertContains(response, 'data-image-base="/catalog-images"')
                self.assertContains(response, f'data-missing-image="{fallback}"')

    def test_browser_can_reuse_data_until_file_is_replaced(self) -> None:
        """
        Checks that a matching tag avoids a download and replacing the file makes new data available.
        """
        original = '{"text":"χαῖρε"}'.encode()
        self.index.write_bytes(original)
        with self.assertLogs(LOGGER, level='DEBUG') as logs:
            response = self.client.get(self.index_url)
        messages = '\n'.join(logs.output)
        self.assertIn(f'stat.st_size, ``{len(original)}``, response.status_code, ``200``', messages)
        self.assertNotIn('χαῖρε', messages)
        assert isinstance(response, FileResponse)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'application/json')
        self.assertEqual(response.getvalue(), original)
        tag = response['ETag']
        unchanged = self.client.get(self.index_url, HTTP_IF_NONE_MATCH=tag)
        assert isinstance(unchanged, HttpResponseNotModified)
        self.assertEqual(unchanged.status_code, 304)
        self.assertEqual(unchanged['ETag'], tag)

        updated = self.index.with_suffix('.new')
        updated.write_bytes(b'{"text":"Julia"}')
        updated.replace(self.index)
        changed = self.client.get(self.index_url, HTTP_IF_NONE_MATCH=tag)
        assert isinstance(changed, FileResponse)
        self.assertNotEqual(changed['ETag'], tag)
        self.assertEqual(changed.getvalue(), self.index.read_bytes())

    def test_relative_path_starts_beside_the_project(self) -> None:
        """
        Checks that a relative path starts in the directory containing .env.
        """
        self.index.write_bytes(b'{}')
        base_dir = str(self.index.parent / 'project')
        with self.settings(BASE_DIR=base_dir), patch.object(settings_app, 'LUNR_INDEX_PATH', self.index.name):
            response = self.client.get(self.index_url)
            assert isinstance(response, FileResponse)
            self.assertEqual(response.getvalue(), b'{}')

    def test_missing_file_directory_or_setting(self) -> None:
        """
        Checks that the log distinguishes missing settings, files and directories without exposing paths to the browser.
        """
        missing_parent = self.index.parent / 'missing' / self.index.name
        cases = [(None, None), ('', None), (str(self.index), True), (str(missing_parent), False)]
        for filename, parent_is_dir in cases:
            with self.subTest(filename=filename), patch.object(settings_app, 'LUNR_INDEX_PATH', filename):
                with self.assertLogs(LOGGER, level='WARNING') as logs:
                    response = self.client.get(self.index_url)
                warning = logs.records[0].getMessage()
                if filename:
                    self.assertIn(f'path, ``{filename}``', warning)
                    self.assertIn(f'errno, ``{errno.ENOENT}``', warning)
                    self.assertIn(os.strerror(errno.ENOENT), warning)
                    self.assertIn(f'parent_is_dir, ``{parent_is_dir}``', warning)
                else:
                    self.assertIn('USEPWEB__LUNR_INDEX_PATH is unset or empty', warning)
                assert isinstance(response, JsonResponse)
                self.assertEqual(response.status_code, 503)
                self.assertJSONEqual(response.content, {'error': 'Search data is unavailable.'})
