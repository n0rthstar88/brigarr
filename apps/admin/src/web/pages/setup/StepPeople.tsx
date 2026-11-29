import type { JellyfinUserAudit } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { STEP_LEDE, STEP_TITLE } from './copy';
import { StepShell } from './Setup';

/** Step 7: which Jellyfin admin is you (the owner). Kid / Member / Admin per person stays on the Users page. */
export function StepPeople(props: { api: { users(): Promise<{ users: JellyfinUserAudit[] }>; step(id: 'people', v: { ownerJellyfinId: string }): Promise<unknown> }; onDone(): void }) {
  const [users, setUsers] = useState<JellyfinUserAudit[] | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { props.api.users().then((r) => setUsers(r.users), () => setError('Could not read Jellyfin’s users.')); }, []);
  const admins = (users ?? []).filter((u) => u.isAdmin && !u.isDisabled);
  return (
    <StepShell title={STEP_TITLE.people} lede={STEP_LEDE.people} canContinue={owner !== null} reason="Pick which Jellyfin admin is you." continueLabel="Save"
      onContinue={() => { void props.api.step('people', { ownerJellyfinId: owner! }).then(props.onDone, (e: unknown) => setError(e instanceof Error ? e.message : 'Could not save.')); }}>
      <p>Which of these Jellyfin admins is you?</p>
      {users === null && !error ? <p className="hm-muted">Loading…</p> : null}
      <div role="radiogroup" aria-label="You in Jellyfin">
        {admins.map((u) => <label key={u.id} className="hm-check"><input type="radio" name="owner" aria-label={u.name} checked={owner === u.id} onChange={() => setOwner(u.id)} /> {u.name}</label>)}
      </div>
      <p className="hm-muted">Kid, Member and Admin for everyone else: on the Users page, any time.</p>
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
    </StepShell>
  );
}
