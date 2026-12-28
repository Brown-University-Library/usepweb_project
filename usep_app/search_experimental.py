import logging
import os
from pathlib import Path

from django.conf import settings
from django.http import FileResponse, HttpRequest, HttpResponse, JsonResponse
from django.http.response import HttpResponseBase
from django.shortcuts import render
from django.utils.cache import get_conditional_response
from django.views.decorators.http import require_safe

from usep_app import settings_app

log = logging.getLogger(__name__)


@require_safe
def search_form(request: HttpRequest) -> HttpResponse:
    """
    Displays the browser search page without querying Solr.
    Called by: Django's URL dispatcher.
    """
    context = {'image_base': settings_app.INSCRIPTIONS_URL_SEGMENT.rstrip('/')}
    return render(request, 'usep_templates/search_experimental.html', context)


@require_safe
def search_index(request: HttpRequest) -> HttpResponseBase:
    """
    Streams the prepared catalog and Lunr index together, unless the browser already has this copy.
    Called by: Django's URL dispatcher.
    """
    filename = settings_app.LUNR_INDEX_PATH
    if not filename:
        return JsonResponse({'error': 'Search data is unavailable.'}, status=503)

    try:
        index_file = (Path(settings.BASE_DIR).parent / filename).open('rb')
    except OSError as exc:
        log.warning('Cannot open experimental search data, errno, ``%s``', exc.errno)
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
    return response
