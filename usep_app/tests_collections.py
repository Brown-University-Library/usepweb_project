from django.http import HttpResponse
from django.test import TestCase
from django.urls import reverse
from lxml import html

from usep_app.models import FlatCollection


class AuctionCollectionsTest(TestCase):
    def collections_page(self) -> html.HtmlElement:
        """
        Checks that the collection directory renders and returns its HTML for navigation checks.
        """
        response = self.client.get(reverse('collections_url'))
        assert isinstance(response, HttpResponse)
        self.assertEqual(response.status_code, 200)
        return html.fromstring(response.content)

    def test_auction_link_follows_italy_and_skips_the_states(self) -> None:
        """
        Checks that AUCT links to one section between Italy and the US, including when two sales share the code.
        """
        FlatCollection(collection_code='ITA.Test', region_code='ITA', region_name='Italy').save()
        FlatCollection(collection_code='RI.Test', region_code='RI', region_name='Rhode Island').save()
        FlatCollection(collection_code='AUCT.One', region_code='AUCT', region_name='Auctions').save()
        FlatCollection(collection_code='AUCT.Two', region_code='AUCT', region_name='Auctions').save()
        page = self.collections_page()

        self.assertEqual(page.xpath('//*[@id="listrow1"]//a/text()'), ['RI'])
        self.assertEqual(page.xpath('//*[@id="listrow2"]//a/text()'), ['ITA', 'AUCT'])
        self.assertEqual(page.xpath('//*[@id="listrow2"]//a/@href'), ['#ita', '#auct'])
        self.assertEqual(page.xpath('//div[@class="region"]/h2/text()'), ['Italy', 'Auctions', 'USA'])
        self.assertEqual(page.xpath('//*[@id="auct"]/text()'), ['Auctions'])
        self.assertEqual(
            page.xpath('//div[@class="description"]/a[1]/text()'), ['ITA.Test', 'AUCT.One', 'AUCT.Two', 'RI.Test']
        )

    def test_auct_without_region_keeps_its_collection_link(self) -> None:
        """
        Checks that the existing Auct collection has a destination without recoding other blank regions.
        """
        FlatCollection(collection_code='Auct').save()
        FlatCollection(collection_code='Other').save()
        page = self.collections_page()

        self.assertEqual(page.xpath('//*[@id="listrow2"]//a/@href'), ['#auct'])
        self.assertEqual(page.xpath('//a[text()="Auct"]/preceding::h2[1]/@id'), ['auct'])
        self.assertEqual(page.xpath('//a[text()="Auct"]/@href'), ['../collections/Auct/'])
        self.assertEqual(page.xpath('//a[text()="Other"]/preceding::h2[1]/text()'), ['USA'])
