import type { StepId } from './copy';

/** The wizard's steps in order (same list as the server's STEP_IDS). */
export const STEP_IDS_WEB: readonly StepId[] = ['owner', 'apps', 'provider', 'indexers', 'drives', 'quality', 'people', 'guest', 'extras', 'review'];
