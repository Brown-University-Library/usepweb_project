from __future__ import annotations


def collection_sections(rows: list[dict[str, str]]) -> dict[str, list[dict[str, str]]]:
    """
    Groups the ordered directory rows for display without changing the collection data.
    Called by: usep_app.views.collections().
    """
    sections: dict[str, list[dict[str, str]]] = {'Italy': [], 'Auctions': [], 'USA': []}
    for row in rows:
        code = row['region_code']
        ## The existing Auct collection has no region code.
        if code == 'AUCT' or (not code and row['collection_code'] == 'Auct'):
            sections['Auctions'].append(row)
        elif 'ITA' in code:
            sections['Italy'].append(row)
        else:
            sections['USA'].append(row)
    if not sections['Auctions']:
        del sections['Auctions']
    return sections
