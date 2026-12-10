/** How often a running apply run or batch is polled, and after how many failed polls the page says so. */
export const POLL_MS = 2000;
export const POLL_FAILURES = 3;
export const OFFLINE_TEXT = "Can't reach the server. Still trying…";
/** The Import list reads both apps' queues and checks files: the sidebar count asks rarely, the open page a bit more often. */
export const IMPORT_COUNT_POLL_MS = 30_000;
export const IMPORT_PAGE_POLL_MS = 10_000;
/** The show page: often while an episode downloads or a search runs, rarely otherwise. */
export const SHOW_BUSY_POLL_MS = 10_000;
export const SHOW_IDLE_POLL_MS = 60_000;
