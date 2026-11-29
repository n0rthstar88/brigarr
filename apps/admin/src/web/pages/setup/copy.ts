/** Wording for the setup wizard's steps (Simple wording by default, as everywhere in Brigarr). */

export type StepId = 'owner' | 'apps' | 'provider' | 'indexers' | 'drives' | 'quality' | 'people' | 'guest' | 'extras' | 'review';

export const STEP_TITLE: Record<StepId, string> = {
  owner: 'Owner account', apps: 'Your apps', provider: 'Usenet provider', indexers: 'Indexers', drives: 'Drives & folders',
  quality: 'Quality', people: 'People', guest: 'Guest site', extras: 'Extras (optional)', review: 'Review & apply',
};

export const STEP_LEDE: Record<StepId, string> = {
  owner: 'This is the account you sign in to Brigarr with. You can add more admins later in Settings.',
  apps: 'Brigarr works on top of these apps. It checks each one as you go.',
  provider: 'Your Usenet provider is where downloads come from. SABnzbd connects to it.',
  indexers: 'Indexers are the search sites that find releases. Prowlarr keeps them and shares them with Sonarr and Radarr.',
  drives: 'Where your movies and shows live. Every app must see them at the same place.',
  quality: 'The rules Brigarr uses to pick releases. You can change them later on the Quality page.',
  people: 'Who you are in Jellyfin, and who is a kid, a member or an admin.',
  guest: 'The site your family and friends use to browse and request.',
  extras: 'Optional: alerts in Discord and monitoring. Skip any of these.',
  review: 'Everything Brigarr is about to change, shown first. It backs up your apps before each change.',
};
