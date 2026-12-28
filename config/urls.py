from django.contrib import admin
from django.urls import path, re_path
from django.views.generic import RedirectView

from usep_app import search, search_experimental, views

admin.autodiscover()


urlpatterns = [

    ## primary app urls...
    re_path( r'^usep/collections/$',  views.collections, name='collections_url' ),
    re_path( r'^usep/collections/(?P<collection>[^/]+)/$',  views.collection, name='collection_url' ),
    re_path( r'^usep/inscription/(?P<inscription_id>[^/]+)/$', views.display_inscription, name='inscription_url' ),

    re_path( r'^usep/publications/$',  views.publications, name='publications_url' ),
    re_path( r'^usep/publication/(?P<publication>[^/]+)/$', views.pub_children, name='publication_url' ),

    re_path( r'^usep/texts/$',  views.texts, name='texts_url' ), # TODO nothing on this page, maybe should remove?
    re_path( r'^usep/links/$',  views.links, name='links_url' ), 
    re_path( r'^usep/about/$',  views.about, name='about_url' ),
    re_path( r'^usep/contact/$',  views.contact, name='contact_url' ),

    re_path( r'^usep/search/$', search.search_form, name='search_url'),
    re_path( r'^usep/search/results/?$', search.results, name='search_results_url'),
    path('usep/search_experimental/', search_experimental.search_form, name='search_experimental_url'),
    path('usep/search_experimental/index.json', search_experimental.search_index, name='search_experimental_index_url'),

    re_path( r'^usep/$',  RedirectView.as_view(pattern_name='collections_url') ),

    ## support urls...
    re_path( r'^usep/version/$',  views.info, name='info_url' ),
    re_path( r'^usep/error_check/$', views.error_check, name='error_check_url' ),  # only generates error if DEBUG == True

    ## other...
    re_path( r'^usep/admin/links/$',  views.admin_links, name='admn_links_url' ),
    path('usep/admin/', admin.site.urls),

    ]
