import { AppSidebar } from '../components/AppSidebar';
import {
  BaseTag, DEFAULT_LAYOUT, SAME_PLACE,
  type Tag,
  type ClassificationReport, type Drive, type LibraryPage, type LibraryRow, type SourceStatus, type TargetSection,
} from '@brigarr/contracts';
import { Banner, Pill, PosterCard, SectionPicker } from '@brigarr/ui';

import { useEffect, useState } from 'react';
import { getLayout, getLibrary, getReport, pinTitle, refreshLibrary, signOut, unpinTitle } from '../api';
import {
  SECTIONS_FOR, SECTION_LABELS, TAG_LABELS, TARGET_LABELS, sidebarCounts, skippedWarning, sourceWarning, tagLabel,
} from '../labels';
import { MoveDialog } from '../components/MoveDialog';
import { useViewMode } from '../view-mode';

const PAGE = 60;
const MOVE_LIMIT = 200;

const KINDS = [{ id: 'movie', label: 'Movies only' }, { id: 'show', label: 'Shows only' }] as const;
const TARGETS = new Set<string>(Object.keys(TARGET_LABELS));

function badge(i: LibraryRow): string {
  const c = i.classification;
  if (!c) return `Not sorted yet · ${i.certification ?? 'unrated'}`;
  const where = c.section ? TARGET_LABELS[c.section] : 'Needs review';
  return `${where} · ${TAG_LABELS[c.rating]}`;
}

function subtitle(i: LibraryRow, simple = false): string {
  const parts: string[] = [i.year, simple ? null : i.drive].filter((x): x is number | Drive => x !== null && x !== undefined).map(String);
  const c = i.classification;
  if (c?.section && SAME_PLACE[c.current] !== c.section) parts.push(`now in ${SECTION_LABELS[c.current]}`);
  return parts.join(' · ');
}

function CardActions(props: { row: LibraryRow; onChange(row: LibraryRow): void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = props.row.classification;
  const simple = useViewMode().mode === 'simple';
  if (!c) return null;
  const update = (p: Promise<LibraryRow['classification']>) =>
    p.then((next) => {
      setOpen(false);
      setError(null);
      props.onChange({ ...props.row, classification: next });
    }).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not change the section.'));
  return (
    <>
      {c.pinned ? (
        <>
          <span className="hm-pill on">{simple ? `You chose ${TARGET_LABELS[c.pinned]}` : 'Pinned'}</span>
          <button type="button" className="hm-pill" onClick={() => void update(unpinTitle(props.row.key))}>{simple ? 'Undo' : 'Unpin'}</button>
        </>
      ) : null}
      <button type="button" className="hm-pill" onClick={() => setOpen((o) => !o)}>Change section</button>
      {open ? (
        <SectionPicker
          options={SECTIONS_FOR[props.row.kind].map((s) => ({ id: s, label: TARGET_LABELS[s] }))}
          value={c.section}
          suggested={c.suggested}
          onPick={(s) => void update(pinTitle(props.row.key, s as TargetSection))}
        />
      ) : null}
      {error ? <span className="hm-error">{error}</span> : null}
    </>
  );
}

export function LibraryPageView(props: { onNavigate?(id: string, opts?: { showId?: number; movieId?: number }): void }) {
  const [target, setTarget] = useState<TargetSection | 'all'>('all');
  const [drive, setDrive] = useState<Drive | undefined>();
  const [kind, setKind] = useState<'movie' | 'show' | undefined>();
  const [tag, setTag] = useState<Tag | undefined>();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<LibraryRow[]>([]);
  const [total, setTotal] = useState(0);
  const [sources, setSources] = useState<SourceStatus[]>([]);
  const [report, setReport] = useState<ClassificationReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reload, setReload] = useState(0);
  const [drives, setDrives] = useState<Drive[]>(DEFAULT_LAYOUT.drives);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [moving, setMoving] = useState(false);
  const simple = useViewMode().mode === 'simple';
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Filters set elsewhere (e.g. in Advanced) stay visible and counted, so a short list always says why.
  const activeFilters = (drive ? 1 : 0) + (tag ? 1 : 0);
  const showFilters = !simple || filtersOpen || activeFilters > 0;

  useEffect(() => {
    getLayout().then((l) => setDrives(l.drives), () => undefined);
  }, []);

  const loadReport = () => void getReport().then(setReport, () => setReport(null));
  useEffect(loadReport, []);

  useEffect(() => {
    const t = setTimeout(() => setSearch(typed.trim()), 250);
    return () => clearTimeout(t);
  }, [typed]);

  useEffect(() => setOffset(0), [target, drive, kind, tag, search]);

  useEffect(() => {
    let live = true;
    getLibrary({
      search: search || undefined,
      target: target === 'all' ? undefined : target,
      drive,
      kind,
      tag,
      limit: PAGE,
      offset,
    })
      .then((page: LibraryPage) => {
        if (!live) return;
        setItems((prev) => (offset === 0 ? page.items : [...prev, ...page.items]));
        setTotal(page.total);
        setSources(page.sources);
        setError(null);
      })
      .catch(() => live && setError('Could not load the library.'));
    return () => {
      live = false;
    };
  }, [search, target, drive, kind, tag, offset, reload]);

  function select(id: string) {
    setMenuOpen(false);
    if (id === 'all' || TARGETS.has(id)) return setTarget(id as TargetSection | 'all');
    props.onNavigate?.(id);
  }

  async function refresh() {
    const res = await refreshLibrary().catch(() => null);
    if (res) setSources(res.sources);
    setOffset(0);
    setReload((n) => n + 1);
    loadReport();
  }

  function changed(next: LibraryRow) {
    setItems((prev) => prev.map((r) => (r.key === next.key ? next : r)));
    loadReport();
  }

  const toggle = (key: string) => setPicked((prev) => {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const toggleSelecting = () => { setSelecting((on) => !on); setPicked(new Set()); setMoving(false); };

  return (
    <div className={`hm-shell${menuOpen ? ' open' : ''}`}>
      <AppSidebar active={target} counts={sidebarCounts(report)} onSelect={select} onSignOut={() => void signOut()} />
      <main className="hm-main">
        <button type="button" className="hm-pill hm-menu" onClick={() => setMenuOpen((o) => !o)}>☰ Menu</button>
        {sources.filter((s) => !s.ok).map((s) => <Banner key={s.app}>{sourceWarning(s)}</Banner>)}
        {sources.filter((s) => s.skipped > 0).map((s) => <Banner key={`${s.app}-skipped`}>{skippedWarning(s)}</Banner>)}
        {error ? <Banner>{error}</Banner> : null}
        <input
          className="hm-search"
          placeholder="Search movies and shows…"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <div className="hm-pills">
          {simple ? <Pill label={activeFilters > 0 ? `Filters (${activeFilters})` : 'Filters'} on={filtersOpen || activeFilters > 0} onClick={() => setFiltersOpen((o) => !o)} /> : null}
          {showFilters ? drives.map((d) => <Pill key={d} label={d} on={drive === d} onClick={() => setDrive(drive === d ? undefined : d)} />) : null}
          {KINDS.map((k) => <Pill key={k.id} label={k.label} on={kind === k.id} onClick={() => setKind(kind === k.id ? undefined : k.id)} />)}
          {showFilters ? (
          <select
              className="hm-select"
              aria-label="Tag"
              value={tag ?? ''}
              onChange={(e) => setTag(e.target.value ? (e.target.value as Tag) : undefined)}
            >
              <option value="">Any tag</option>
              {[...BaseTag.options, ...drives].map((t) => <option key={t} value={t}>{tagLabel(t)}</option>)}
            </select>
          ) : null}
          <span className="hm-muted hm-count">Showing {items.length} of {total}</span>
          <button type="button" className="hm-pill" onClick={() => void refresh()}>Refresh</button>
          <Pill label="Select" on={selecting} onClick={toggleSelecting} />
        </div>
        {selecting ? (
          <div className="hm-pills">
            <span>{picked.size} selected</span>
            <button type="button" className="hm-pill" onClick={() => setPicked(new Set(items.map((i) => i.key)))}>Select all on this page</button>
            <button type="button" className="hm-btn" disabled={picked.size === 0 || picked.size > MOVE_LIMIT} onClick={() => setMoving(true)}>Move…</button>
            {picked.size > MOVE_LIMIT ? <span className="hm-error">Move up to {MOVE_LIMIT} titles at a time.</span> : null}
          </div>
        ) : null}
        {moving ? (
          <MoveDialog
            keys={[...picked]}
            drives={drives}
            onClose={() => setMoving(false)}
            onStarted={() => { setMoving(false); setSelecting(false); setPicked(new Set()); props.onNavigate?.('moves'); }}
          />
        ) : null}
        <div className="hm-grid">
          {items.map((i) => (
            <PosterCard key={i.key} title={i.title} badge={badge(i)} subtitle={subtitle(i, simple)} posterUrl={i.posterUrl}
              onOpen={selecting ? undefined : i.source === 'sonarr' ? () => props.onNavigate?.('show', { showId: i.sourceId }) : () => props.onNavigate?.('movie', { movieId: i.sourceId })}>
              {selecting ? (
                <label>
                  <input type="checkbox" aria-label={`Select ${i.title}`} checked={picked.has(i.key)} onChange={() => toggle(i.key)} /> Select
                </label>
              ) : null}
              <CardActions row={i} onChange={changed} />
            </PosterCard>
          ))}
        </div>
        {items.length < total ? (
          <p><button type="button" className="hm-btn" onClick={() => setOffset(items.length)}>Load more</button></p>
        ) : null}
      </main>
    </div>
  );
}
