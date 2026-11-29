/** Phase 6d: the built-in welcome guide. Addresses and names come from settings; nothing here names a server or a person. */

export interface Device { id: string; label: string; steps(jf: string, user: string): string[] }

const signIn = (jf: string, user: string) => [
  `When it asks for a server, enter ${jf}`,
  `Sign in as "${user}" with the password you just chose.`,
];

export const DEVICES: Device[] = [
  { id: 'firestick', label: 'Fire Stick', steps: (jf, user) => [
    'On the home screen go to Find, then Search, and type "Jellyfin".',
    'Pick Jellyfin for Fire TV and choose Get (or Download).',
    'Open Jellyfin.', ...signIn(jf, user)] },
  { id: 'googletv', label: 'Google TV / Android TV', steps: (jf, user) => [
    'Open the Apps tab (or Google Play) and search for "Jellyfin".',
    'Install Jellyfin for Android TV.',
    'Open Jellyfin.', ...signIn(jf, user)] },
  { id: 'android', label: 'Android phone', steps: (jf, user) => [
    'Open Google Play and search for "Jellyfin".',
    'Install Jellyfin and open it.', ...signIn(jf, user)] },
  { id: 'ios', label: 'iPhone / iPad', steps: (jf, user) => [
    'Open the App Store and search for "Jellyfin".',
    'Install Jellyfin Mobile (Swiftfin works too) and open it.', ...signIn(jf, user)] },
  { id: 'pc', label: 'PC / browser', steps: (jf, user) => [
    `Open ${jf} in your web browser — that's all you need.`,
    `Sign in as "${user}" with the password you just chose.`,
    'Want an app instead? Jellyfin Media Player is at jellyfin.org/downloads.'] },
  { id: 'smarttv', label: 'Smart TV', steps: (jf, user) => [
    "Search your TV's app store for \"Jellyfin\". Some TVs have it, many don't.",
    'If you find it, install and open it.', ...signIn(jf, user),
    "If your TV doesn't have it, use a Fire Stick or Google TV plugged into the TV instead."] },
];

export function requestingSteps(site: string): string[] {
  return [
    `Open ${site} in the browser on your phone or computer and sign in with the same username and password.`,
    'Search for a movie or show and press Request.',
    "You'll see its progress under Requests. Turn on emails under Account to hear when it's ready.",
    'On a phone, use your browser menu and choose "Add to home screen" so it opens like an app.',
  ];
}
