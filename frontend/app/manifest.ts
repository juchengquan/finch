import type { MetadataRoute } from 'next';

// The web app manifest (served at /manifest.webmanifest, under the base path in
// production). It is what makes an iOS home-screen launch open without Safari's
// chrome: `display: standalone` plus the `appleWebApp` metadata in layout.tsx.
// Relative URLs resolve against the manifest's own location, so the base path
// needs no mention here (the same trick flock uses).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Finch',
    short_name: 'Finch',
    description: 'Personal expense tracker with multi-currency support',
    start_url: './',
    scope: './',
    display: 'standalone',
    background_color: '#f5f1ea',
    theme_color: '#c96442',
    icons: [
      { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' },
      { src: 'apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  };
}
