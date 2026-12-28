'use strict';

const $ = (id) => document.getElementById(id);
const form = $('searchform');

async function loadSearch() {
  $('pagetitle').tabIndex = -1;
  $('aboutButton').onclick = () => $('aboutSearch').showModal();
  $('load-status').hidden = false;
  try {
    const response = await fetch(form.dataset.indexUrl);
    if (!response.ok) throw new Error('Search data unavailable.');
    setupSearch(await response.json());
  } catch (error) {
    form.hidden = true;
    $('results').hidden = true;
    $('load-error').hidden = false;
    console.error('Unable to load the inscription catalog.', error);
  } finally {
    $('load-status').hidden = true;
  }
}

function setupSearch({ catalog: { rows, labels, directory }, lunrIndex }) {
  const titles = {
    text_genre: 'Genre',
    object_type: 'Type of Object',
    material: 'Material',
    language: 'Language',
    writing: 'Writing',
    condition: 'Condition',
    char: 'Special Characters',
    status: 'Transcription Status',
    name: 'Names',
    fake: 'Forgeries',
  };

  const facetKeys = [
    'condition',
    'language',
    'material',
    'object_type',
    'text_genre',
    'writing',
    'status',
    'char',
    'name',
    'fake',
  ];
  const missing = new Set(['condition', 'material', 'writing', 'char', 'name']);
  const blanks = {
    text_genre: 'Any genre',
    object_type: 'Any object type',
    material: 'Any material',
    language: 'Any language',
    writing: 'Any writing',
    condition: 'Any condition',
    char: 'Any character',
  };
  const formKeys = Object.keys(blanks);
  if (
    lunrIndex.version !== lunr.version ||
    lunrIndex.fieldVectors.length !== rows.length ||
    !lunrIndex.fieldVectors.every(([field], i) => field === 'text/' + i) ||
    !rows.every((row) => row.id && row.col && facetKeys.every((key) => Array.isArray(row.f[key])))
  ) {
    throw new Error('The catalog and index do not match.');
  }
  const index = lunr.Index.load(lunrIndex);
  labels.status = { transcription: 'Fully transcribed', metadata: 'Metadata', bib_only: 'Citations only' };
  labels.fake = { fake: 'Fake', not_fake: 'Genuine' };
  const all = rows.map((r, i) => i);
  const ids = new Map(rows.map((r, i) => [r.id.toLowerCase(), i]));
  const codes = new Set([...Object.keys(directory), ...rows.map((r) => r.col)].map((v) => v.toLowerCase()));

  const pageSize = 25;
  const smallScreen = matchMedia('(max-width:650px)');
  let activePicker, previewTimer, activeQuery;
  const pickers = new Map();

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function icon(name, cls = 'icon sm') {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'),
      use = document.createElementNS(ns, 'use');
    svg.setAttribute('class', cls);
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '#' + name);
    svg.append(use);
    return svg;
  }
  function button(text, cls, action) {
    const b = el('button', cls, text);
    b.type = 'button';
    b.onclick = action;
    return b;
  }
  function link(type, code) {
    const a = el('a', '', code);
    const value = encodeURIComponent(code);
    a.href =
      type === 'inscription'
        ? form.dataset.inscriptionUrl.replace('INSCRIPTION_ID', value)
        : form.dataset.collectionUrl.replace('COLLECTION_CODE', value);
    a.target = '_blank';
    a.rel = 'noopener';
    a.append(icon('out'));
    return a;
  }
  function labelFor(key, value) {
    if (value === 'none_value') return 'No Value';
    if (key === 'material' && value === 'marble') return 'Marble (unspecified)';
    if (key === 'material' && value === 'stone.marble') return 'Marble (stone)';
    const label = labels[key] && Object.hasOwn(labels[key], value) ? labels[key][value] : value;
    if (key === 'char' || key === 'name') return label;
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  function num(n) {
    return n.toLocaleString('en-US');
  }
  function year(y) {
    return y < 0 ? -y + ' BCE' : (y || 1) + ' CE';
  }
  function decodeYear(s) {
    return s.trim().replace(/^−/, '-');
  }
  function yearError(p) {
    const a = decodeYear(p.get('notBefore') || ''),
      b = decodeYear(p.get('notAfter') || '');
    if (!a && !b) return '';
    if (!a || !b) return 'Enter both years, or leave both dates blank.';
    if (![a, b].every((x) => /^[+-]?\d{1,4}$/.test(x) && Math.abs(Number(x)) <= 1000))
      return 'Use whole years from −1000 to 1000. Enter a negative year for BCE.';
    return +a > +b ? 'Not Before must be earlier than or equal to Not After.' : '';
  }
  function tokens(s) {
    // Match the Unicode tokenization used to build the index, including Greek accents.
    const words = s
      .normalize('NFC')
      .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
      .toLowerCase();
    return words.match(/[\p{L}\p{M}]+|\p{N}+/gu) || [];
  }

  // Full text produces candidates. Exact structured values are always tested separately.
  function candidates(text) {
    if (!text) return all;
    const lower = text.toLowerCase();
    if (ids.has(lower)) return [ids.get(lower)];
    if (codes.has(lower)) return all.filter((i) => rows[i].col.toLowerCase() === lower);
    const words = [...new Set(tokens(text))];
    if (!words.length) return [];
    return index
      .query((q) => {
        for (const word of words) q.term(word, { usePipeline: false });
      })
      .map((hit) => +hit.ref);
  }
  function filtered(p) {
    const left = decodeYear(p.get('notBefore') || ''),
      right = decodeYear(p.get('notAfter') || '');
    const contained = p.get('date_type') === 'exclusive';
    const status = p.get('status'),
      hide = p.get('fake') === 'hide';
    const rules = [];
    for (const k of formKeys) {
      const values = p.getAll(k).filter(Boolean);
      if (values.length) rules.push([k, values]);
    }
    for (const k of facetKeys) {
      const value = p.getAll('facet_' + k).find(Boolean);
      if (value) rules.push([k, [value]]);
    }
    return candidates((p.get('text') || '').trim()).filter((i) => {
      const { start, end, f } = rows[i];
      if (status === 'transcription' && f.status[0] !== 'transcription') return false;
      if (status === 'metadata' && f.status[0] === 'bib_only') return false;
      if (hide && f.fake[0] === 'fake') return false;
      if (
        left &&
        (start == null ||
          end == null ||
          (contained ? start < +left || end > +right : start > +right || end < +left))
      )
        return false;
      return rules.every(([k, values]) =>
        values.some((v) => (v === 'none_value' ? !f[k].length : f[k].includes(v))),
      );
    });
  }
  function countValues(hits) {
    const counts = Object.fromEntries(facetKeys.map((k) => [k, new Map()]));
    for (const i of hits) {
      const f = rows[i].f;
      for (const k of facetKeys) {
        const m = counts[k],
          values = f[k].length ? f[k] : missing.has(k) ? ['none_value'] : [];
        for (const value of values) m.set(value, (m.get(value) || 0) + 1);
      }
    }
    return counts;
  }
  // Retain a refinement only while its corresponding form field stays the same.
  function readForm() {
    const p = new URLSearchParams(new FormData(form));
    for (const key of ['notBefore', 'notAfter']) p.set(key, decodeYear(p.get(key)));
    p.set('text', p.get('text').trim());
    if (!p.get('text')) p.delete('text');
    if (!p.get('notBefore') && !p.get('notAfter')) {
      p.delete('notBefore');
      p.delete('notAfter');
      if (p.get('date_type') === 'inclusive') p.delete('date_type');
    }
    if (activeQuery) {
      for (const k of facetKeys) {
        const key = 'facet_' + k;
        const v = activeQuery.getAll(key).find(Boolean);
        if (v && p.getAll(k).join('|') === activeQuery.getAll(k).join('|')) p.set(key, v);
      }
    }
    return p;
  }
  function preview() {
    clearTimeout(previewTimer);
    $('datehelp').textContent =
      $('date_type').value === 'exclusive'
        ? 'Exclusive requires the entire range to fit.'
        : 'Inclusive matches any overlap.';
    const p = readForm();
    const error = yearError(p);
    if (error) {
      $('preview').textContent = error;
      return;
    }
    const n = filtered(p).length;
    $('preview').replaceChildren(
      el('strong', '', num(n)),
      ' matching ' + (n === 1 ? 'inscription' : 'inscriptions'),
    );
  }
  function clearError() {
    $('error').hidden = true;
    for (const e of [$('notBefore'), $('notAfter')]) e.removeAttribute('aria-invalid');
  }
  function showError(msg) {
    expand(true);
    $('error').textContent = msg;
    $('error').hidden = false;
    for (const e of [$('notBefore'), $('notAfter')]) e.setAttribute('aria-invalid', 'true');
    (!$('notBefore').value ? $('notBefore') : $('notAfter')).focus();
  }
  function expand(show) {
    closePicker();
    $('advanced').hidden = !show;
    if (show && activeQuery) preview();
    $('adv_button').setAttribute('aria-expanded', String(show));
  }
  function fieldSearch(placeholder) {
    const input = el('input');
    input.type = 'search';
    input.placeholder = placeholder;
    input.setAttribute('aria-label', placeholder);
    input.spellcheck = false;
    return input;
  }
  function closePicker(focus = false) {
    if (!activePicker) return;
    const { trigger, menu } = activePicker;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    activePicker = null;
    if (focus) trigger.focus();
  }
  function refreshPicker(picker) {
    const { key, trigger, choices, clear } = picker;
    const selected = choices.filter((cb) => cb.checked).map((cb) => labelFor(key, cb.value));
    clear.disabled = !selected.length;
    trigger.classList.toggle('chosen', selected.length > 0);
    trigger.firstChild.textContent =
      selected.length > 1 ? selected.length + ' selected' : selected[0] || blanks[key];
    trigger.title = selected.join(', ');
    trigger.setAttribute(
      'aria-label',
      titles[key] + ': ' + (trigger.title || trigger.firstChild.textContent),
    );
  }
  // Each menu stores its selections as ordinary form checkboxes.
  function createPicker(key) {
    const box = el('div', 'picker'),
      menu = el('div', 'dropdown'),
      list = el('div', 'choices');
    const finder = fieldSearch('Find an option'),
      findBox = el('div', 'find');
    const bottom = el('div', 'menu-bottom'),
      choices = [],
      empty = el('p', 'none', 'No matching options');
    const trigger = button('', 'picker-trigger', () => {
      const open = menu.hidden;
      closePicker();
      if (!open) return;
      activePicker = picker;
      trigger.setAttribute('aria-expanded', 'true');
      menu.hidden = false;
      finder.value = '';
      finder.oninput();
      list.scrollTop = 0;
      const rect = trigger.getBoundingClientRect();
      menu.classList.toggle(
        'above',
        innerHeight - rect.bottom < menu.offsetHeight + 8 && rect.top > menu.offsetHeight + 8,
      );
      finder.focus({ preventScroll: true });
      const bounds = menu.getBoundingClientRect();
      if (bounds.bottom > innerHeight || bounds.top < 0) menu.scrollIntoView({ block: 'nearest' });
    });
    trigger.id = key;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', 'choices-' + key);
    trigger.append(el('span'), icon('chevron'));
    const caption = el('label', '', titles[key]);
    caption.htmlFor = key;
    menu.id = 'choices-' + key;
    menu.hidden = true;
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', titles[key]);
    for (const v of Object.keys(labels[key])) {
      const cb = el('input'),
        label = el('label', 'check');
      cb.type = 'checkbox';
      cb.name = key;
      cb.value = v;
      label.append(cb, el('span', '', labelFor(key, v)));
      list.append(label);
      choices.push(cb);
    }
    finder.oninput = () => {
      const query = finder.value.trim().toLowerCase();
      let n = 0;
      for (const cb of choices) {
        const visible = (cb.parentElement.textContent + ' ' + cb.value).toLowerCase().includes(query);
        cb.parentElement.hidden = !visible;
        if (visible) n++;
      }
      empty.hidden = n > 0;
    };
    finder.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === 'ArrowDown') {
        e.preventDefault();
        const first = choices.find((c) => !c.parentElement.hidden);
        if (first) first.focus();
      }
    };
    const clear = button('Clear', '', () => {
      choices.forEach((c) => (c.checked = false));
      refreshPicker(picker);
      preview();
      finder.focus();
    });
    const picker = { key, box, menu, trigger, choices, clear };
    menu.addEventListener('change', () => refreshPicker(picker));
    findBox.append(finder);
    bottom.append(
      clear,
      button('Done', '', () => closePicker(true)),
    );
    menu.append(findBox, list, empty, bottom);
    box.append(caption, trigger, menu);
    $('options').insertBefore(box, $('forgeries'));
    pickers.set(key, picker);
    refreshPicker(picker);
  }
  function loadForm(p) {
    form.reset();
    if (p) {
      $('fulltext').value = (p.get('text') || '').slice(0, 512);
      for (const k of ['notBefore', 'notAfter']) $(k).value = p.get(k) || '';
      $('date_type').value = p.get('date_type') === 'exclusive' ? 'exclusive' : 'inclusive';
      $('fake').value = p.get('fake') === 'hide' ? 'hide' : 'include';
      form.elements.namedItem('status').value = ['transcription', 'metadata'].includes(p.get('status'))
        ? p.get('status')
        : 'bib_only';
      for (const [k, picker] of pickers) {
        const selected = new Set(p.getAll(k));
        for (const cb of picker.choices) cb.checked = selected.has(cb.value);
      }
    }
    for (const picker of pickers.values()) refreshPicker(picker);
    clearError();
    if (!activeQuery) preview();
  }

  // The fragment holds the search, refinements and page number. Changing it never reloads Django.
  let renderedHash;
  function navigate(view, p) {
    closePicker();
    const next = '#' + view + (p ? '?' + p.toString() : '');
    if (location.hash !== next) location.hash = next;
    route();
  }
  function revise(change, keepPage = false) {
    const p = new URLSearchParams(activeQuery);
    if (!keepPage) p.delete('page');
    change(p);
    navigate('results', p);
  }
  function removeFacets(p) {
    for (const k of facetKeys) p.delete('facet_' + k);
  }
  function showActive(p) {
    const container = $('applied');
    container.replaceChildren();
    function add(text, change) {
      const b = button(text, 'chip', () => revise(change));
      b.setAttribute('aria-label', 'Remove ' + text);
      b.append(icon('close'));
      container.append(b);
    }
    if (p.get('text')) add('“' + p.get('text') + '”', (q) => q.delete('text'));
    if (p.get('status') === 'transcription') add('Fully transcribed', (q) => q.set('status', 'bib_only'));
    if (p.get('status') === 'metadata') add('With metadata', (q) => q.set('status', 'bib_only'));
    if (p.get('fake') === 'hide') add('Forgeries hidden', (q) => q.set('fake', 'include'));
    if (p.get('notBefore'))
      add(
        year(+p.get('notBefore')) +
          ' – ' +
          year(+p.get('notAfter')) +
          (p.get('date_type') === 'exclusive' ? ' · Exclusive' : ' · Inclusive'),
        (q) => {
          q.delete('notBefore');
          q.delete('notAfter');
        },
      );
    for (const k of formKeys) {
      for (const v of new Set(p.getAll(k).filter(Boolean))) {
        add(titles[k] + ': ' + labelFor(k, v), (q) => {
          const keep = q.getAll(k).filter((x) => x !== v);
          q.delete(k);
          keep.forEach((s) => q.append(k, s));
        });
      }
    }
    for (const k of facetKeys) {
      const key = 'facet_' + k,
        v = p.getAll(key).find(Boolean);
      if (v) add(titles[k] + ': ' + labelFor(k, v), (q) => q.delete(key));
    }
    $('unrefine').hidden = !facetKeys.some((k) => p.get('facet_' + k));
  }
  // Count all matching rows. Draw long lists, especially names, in batches.
  function renderFacets(hits, p) {
    const parent = $('facets');
    const counts = countValues(hits);
    parent.replaceChildren();
    $('refine').hidden = !hits.length;
    for (const k of facetKeys) {
      const values = [...counts[k]].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      if (!values.length) continue;
      const key = 'facet_' + k,
        chosen = p.getAll(key).find(Boolean);
      const section = el('details', chosen ? 'active' : ''),
        summary = el('summary', '', titles[k]);
      section.open = !!chosen || ['condition', 'language', 'material'].includes(k);
      summary.append(icon('chevron', 'icon sm expander'));
      section.append(summary);
      const list = el('div', 'facet-values');
      const input = fieldSearch('Find ' + titles[k].toLowerCase());
      input.className = 'facet-filter';
      if (values.length > 8) section.append(input);
      function populate() {
        const term = input.value.trim().toLowerCase();
        const shown = term
          ? values.filter(([v]) => (labelFor(k, v) + ' ' + v).toLowerCase().includes(term))
          : values;
        let n = 0;
        list.replaceChildren();
        if (!shown.length) list.append(el('p', 'none', 'No matching options'));
        function appendBatch() {
          const stop = Math.min(n + 60, shown.length);
          while (n < stop) {
            const [v, count] = shown[n++];
            const b = button('', 'facet-value', () =>
              revise((q) => {
                if (chosen === v) q.delete(key);
                else q.set(key, v);
              }),
            );
            b.setAttribute('aria-pressed', String(chosen === v));
            b.append(el('span', '', labelFor(k, v)), el('span', '', num(count)));
            list.append(b);
          }
          if (n < shown.length) {
            const more = button('Show more (' + num(shown.length - n) + ' remaining)', 'facet-value', () => {
              const prev = more.previousElementSibling;
              more.remove();
              appendBatch();
              prev.nextElementSibling.focus();
            });
            list.append(more);
          }
        }
        appendBatch();
      }
      input.oninput = populate;
      section.append(list);
      parent.append(section);
      if (section.open) populate();
      section.ontoggle = () => {
        if (section.open && !list.childElementCount) populate();
      };
    }
  }
  function thumbnail(row) {
    const image = el('img', 'thumb');
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    const showMissing = () => {
      image.alt = 'No image available';
      image.src = form.dataset.missingImage;
    };
    const graphic = row.graphic_name;
    if (!graphic) {
      showMissing();
    } else {
      image.alt = 'Inscription ' + row.id;
      image.addEventListener('error', showMissing, { once: true });
      image.src = /^https?:\/\//i.test(graphic)
        ? graphic
        : form.dataset.imageBase + '/' + encodeURIComponent(graphic);
    }
    return image;
  }

  // Keep Lunr's ranking within each collection, then display one page.
  function renderItems(hits, p) {
    const pages = Math.ceil(hits.length / pageSize);
    const page = Math.min(pages, Math.max(1, parseInt(p.get('page'), 10) || 1));
    const start = (page - 1) * pageSize;
    const items = $('items'),
      pager = $('pages');
    items.replaceChildren();
    pager.replaceChildren();
    $('total').textContent = num(hits.length) + (hits.length === 1 ? ' result' : ' results');
    if (!hits.length) {
      const div = el('div', 'no-hits');
      div.append(
        el('h3', '', 'No matching inscriptions'),
        el('p', '', 'Remove a filter, check the spelling or accents, or try a wider date range.'),
      );
      items.append(div);
      return;
    }
    if (pages > 1)
      $('total').append(
        ' ',
        el(
          'small',
          '',
          num(start + 1) + '–' + num(Math.min(start + pageSize, hits.length)) + ' of ' + num(hits.length),
        ),
      );
    let last, list;
    const ordered = hits
      .slice()
      .sort((a, b) => (rows[a].col < rows[b].col ? -1 : rows[a].col > rows[b].col ? 1 : 0));
    for (const id of ordered.slice(start, start + pageSize)) {
      const r = rows[id];
      if (last !== r.col) {
        const group = el('section', 'group'),
          head = el('h3');
        if (directory[r.col]) head.append(link('collections', r.col), el('span', '', directory[r.col]));
        else head.textContent = r.col;
        list = el('ul');
        group.append(head, list);
        items.append(group);
        last = r.col;
      }
      const li = el('li', 'row'),
        info = el('div');
      info.append(link('inscription', r.id));
      if (r.desc) info.append(el('p', 'desc', r.desc));
      const details = [labelFor('status', r.f.status[0])];
      if (r.f.language.length) details.push(r.f.language.map((v) => labelFor('language', v)).join(', '));
      if (p.get('notBefore')) details.push(year(r.start) + ' – ' + year(r.end));
      if (r.f.fake[0] === 'fake') details.push('Forgery');
      info.append(el('p', 'meta', details.join('  ·  ')));
      li.append(thumbnail(r), info);
      list.append(li);
    }
    if (pages > 1) {
      const changePage = (n) => revise((q) => q.set('page', n), true);
      const prev = button('Previous', '', () => changePage(page - 1)),
        next = button('Next', '', () => changePage(page + 1));
      prev.disabled = page === 1;
      next.disabled = page === pages;
      const select = el('select');
      select.setAttribute('aria-label', 'Go to page');
      for (let n = 1; n <= pages; n++)
        select.add(new Option('Page ' + n + ' of ' + pages, String(n), false, n === page));
      select.onchange = () => changePage(select.value);
      pager.append(prev, select, next);
    }
  }
  function route(initial = false) {
    renderedHash = location.hash;
    const hash = location.hash.slice(1);
    const resultView = hash.startsWith('results?') || (!hash && location.search.length > 1);
    const args = hash.includes('?')
      ? hash.slice(hash.indexOf('?') + 1)
      : !hash
        ? location.search.slice(1)
        : '';
    const p = args ? new URLSearchParams(args) : null;
    closePicker();
    clearTimeout(previewTimer);
    activeQuery = resultView ? p : null;
    loadForm(p);
    $('refine').classList.remove('mobile-open');
    toggle.setAttribute('aria-expanded', 'false');
    const error = p ? yearError(p) : '';
    const show = resultView && p && !error;
    $('content').classList.toggle('showing', !!show);
    $('pagetitle').textContent = show ? 'Inscription Results' : 'Search Inscriptions';
    document.title = $('pagetitle').textContent + ' · U.S. Epigraphy Project';
    $('results').hidden = !show;
    expand(!show);
    if (error) {
      showError(error);
      return;
    }
    if (show) {
      activeQuery = p;
      const hits = filtered(p);
      showActive(p);
      renderItems(hits, p);
      renderFacets(hits, p);
      if (!initial) $('total').focus({ preventScroll: true });
    } else {
      activeQuery = null;
      if (!initial) $('pagetitle').focus({ preventScroll: true });
    }
    window.scrollTo(0, 0);
  }

  const facetTitle = document.querySelector('.facet-header h2');
  const toggle = button('Refine results', '', () => {
    const open = $('refine').classList.toggle('mobile-open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  toggle.id = 'facet-toggle';
  toggle.setAttribute('aria-controls', 'facets');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.append(icon('chevron', 'icon sm expander'));
  function updateMobile() {
    if (smallScreen.matches) facetTitle.replaceChildren(toggle);
    else facetTitle.textContent = 'Refine results';
    $('fulltext').placeholder = smallScreen.matches
      ? 'Full text, ID or code'
      : 'Search full text, inscription ID or collection code';
  }
  smallScreen.addEventListener('change', updateMobile);
  updateMobile();
  formKeys.forEach(createPicker);
  form.hidden = false;
  form.addEventListener('input', (e) => {
    if (!e.target.name) return;
    clearError();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(preview, 80);
  });
  form.onsubmit = (e) => {
    e.preventDefault();
    const p = readForm(),
      error = yearError(p);
    if (error) {
      showError(error);
      return;
    }
    if (!activeQuery) {
      // Back returns to the filled-in form, even for the first search.
      history.replaceState(null, '', '#search?' + p.toString());
    }
    navigate('results', p);
  };
  $('clear').onclick = () => navigate('search');

  $('adv_button').onclick = () => expand($('advanced').hidden);
  $('edit').onclick = () => {
    const p = new URLSearchParams(activeQuery);
    removeFacets(p);
    p.delete('page');
    navigate('search', p);
  };
  $('unrefine').onclick = () => revise(removeFacets);

  document.querySelectorAll('.examples button').forEach(
    (b) =>
      (b.onclick = () => {
        $('fulltext').value = b.textContent;
        form.requestSubmit();
      }),
  );
  document.addEventListener('pointerdown', (e) => {
    if (activePicker && !activePicker.box.contains(e.target)) closePicker();
  });
  document.addEventListener('focusin', (e) => {
    if (activePicker && !activePicker.box.contains(e.target)) closePicker();
  });
  document.addEventListener('keydown', (e) => {
    if (activePicker && e.key === 'Escape') {
      e.preventDefault();
      closePicker(true);
    }
  });
  window.addEventListener('hashchange', () => {
    if (location.hash !== renderedHash) route();
  });
  route(true);
}

loadSearch();
