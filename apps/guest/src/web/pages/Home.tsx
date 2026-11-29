import type { Row, TitleCard } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { ApiError, getHome } from '../api';
import { TitleRow } from '../components/TitleCard';

export function HomePage(props: { onOpen(card: TitleCard): void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getHome().then((r) => setRows(r.rows), (e) => setError(e instanceof ApiError ? e.message : 'Could not load the home page.'));
  }, []);
  if (error) return <p className="hm-error" role="alert">{error}</p>;
  if (!rows) return <p className="hm-muted">Loading…</p>;
  return <>{rows.map((r) => <TitleRow key={r.id} title={r.title} items={r.items} error={r.error} onOpen={props.onOpen} />)}</>;
}
