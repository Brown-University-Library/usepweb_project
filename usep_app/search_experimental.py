from __future__ import annotations

import logging
import os
from pathlib import Path

from django.conf import settings
from django.http import FileResponse, HttpRequest, HttpResponse, JsonResponse
from django.http.response import HttpResponseBase
from django.shortcuts import render
from django.templatetags.static import static
from django.urls import reverse
from django.utils.cache import get_conditional_response
from django.views.decorators.http import require_safe

from usep_app import settings_app

log = logging.getLogger(__name__)


def _index_path() -> Path | None:
    """
    Interprets relative index paths from the directory containing .env.
    Called by: _index_url() and search_index()
    """
    filename: str | None = settings_app.LUNR_INDEX_PATH
    index_path: Path | None = Path(settings.BASE_DIR).parent / filename if filename else None
    log.debug('USEPWEB__LUNR_INDEX_PATH, ``%s``, index_path, ``%s``', filename, index_path)
    return index_path


def _index_url() -> str:
    """
    Uses the static URL for files under STATIC_ROOT and the Django endpoint elsewhere.
    Called by: search_form()
    """
    index_url: str = reverse('search_experimental_index_url')
    path: Path | None = _index_path()
    reason: str
    if path is None:
        reason = 'Django endpoint because USEPWEB__LUNR_INDEX_PATH is unset or empty'
    elif not settings.STATIC_ROOT:
        reason = 'Django endpoint because STATIC_ROOT is unset or empty'
    else:
        index_path: Path = path.resolve()
        static_root: Path = Path(settings.STATIC_ROOT).resolve()
        log.debug(
            'USEPWEB__STATIC_ROOT, ``%s``, resolved static_root, ``%s``, resolved index_path, ``%s``',
            settings.STATIC_ROOT,
            static_root,
            index_path,
        )
        if static_root in index_path.parents:
            index_url = static(index_path.relative_to(static_root).as_posix())
            reason = 'static URL because the index is under STATIC_ROOT'
            ## The web server handles the next request, so Django will not see a missing static file.
            if log.isEnabledFor(logging.DEBUG):
                log.debug(
                    'Static index is_file, ``%s``, parent_is_dir, ``%s``',
                    os.path.isfile(index_path),
                    os.path.isdir(index_path.parent),
                )
        else:
            reason = 'Django endpoint because the index is outside STATIC_ROOT'
    log.debug('Using %s, index_url, ``%s``', reason, index_url)
    return index_url


@require_safe
def search_form(request: HttpRequest) -> HttpResponse:
    """
    Displays the browser search page without querying Solr.
    Called by: Django's URL dispatcher.
    """
    context = {'image_base': settings_app.INSCRIPTIONS_URL_SEGMENT.rstrip('/'), 'index_url': _index_url()}
    return render(request, 'usep_templates/search_experimental.html', context)


@require_safe
def search_index(request: HttpRequest) -> HttpResponseBase:
    """
    Streams the prepared catalog and Lunr index together, unless the browser already has this copy.
    Called by: Django's URL dispatcher.
    """
    path = _index_path()
    if path is None:
        log.warning('Cannot open experimental search data because USEPWEB__LUNR_INDEX_PATH is unset or empty')
        return JsonResponse({'error': 'Search data is unavailable.'}, status=503)

    try:
        index_file = path.open('rb')
    except OSError as exc:
        log.warning(
            'Cannot open experimental search data, path, ``%s``, errno, ``%s``, reason, ``%s``, parent_is_dir, ``%s``',
            path,
            exc.errno,
            exc.strerror,
            os.path.isdir(path.parent),
        )
        return JsonResponse({'error': 'Search data is unavailable.'}, status=503)

    ## Check the opened file so a replacement during the request cannot change which copy the tag identifies.
    stat = os.fstat(index_file.fileno())
    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}-{stat.st_ino:x}"'
    response = get_conditional_response(request, etag=etag)
    if response is None:
        response = FileResponse(index_file, content_type='application/json')
    else:
        index_file.close()
    response['ETag'] = etag
    response['Cache-Control'] = 'public, no-cache'
    log.debug(
        'Opened experimental search data, stat.st_size, ``%s``, response.status_code, ``%s``',
        stat.st_size,
        response.status_code,
    )
    return response
