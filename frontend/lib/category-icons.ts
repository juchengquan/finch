// The icons a category can have, by the names both apps store, in the groups the native
// app's picker has (`CategoryIcon.groups`, Icons.swift). components/category-glyph.tsx
// draws them; their words are `categories.icons` and `categories.iconGroups`. A name goes
// into the ledger file, so never rename one, and add one to both apps.

export const CATEGORY_ICON_GROUPS = [
  {
    id: 'food',
    icons: [
      'fork', 'cup', 'mug', 'cart', 'wineglass', 'takeout', 'fish', 'carrot', 'leaf', 'water', 'cake',
    ],
  },
  {
    id: 'shopping',
    icons: [
      'bag', 'handbag', 'tshirt', 'jewelry', 'gift', 'giftcard', 'tag', 'sparkles', 'creditcard', 'laptop',
      'box',
    ],
  },
  {
    id: 'transport',
    icons: [
      'car', 'fuel', 'charging', 'plane', 'tram', 'bus', 'ferry', 'bike', 'scooter', 'truck', 'parking',
    ],
  },
  {
    id: 'travel',
    icons: [
      'hotel', 'suitcase', 'map', 'beach', 'mountain', 'globe', 'tent',
    ],
  },
  {
    id: 'home',
    icons: [
      'home', 'key', 'bolt', 'drop', 'flame', 'wifi', 'phone', 'wrench', 'paint', 'sofa', 'light', 'washer',
      'tree', 'trash',
    ],
  },
  {
    id: 'health',
    icons: [
      'heart', 'pills', 'cross', 'bandage', 'stethoscope', 'checkup', 'vision', 'dumbbell', 'run', 'swim',
      'yoga', 'wellness', 'mental', 'sports',
    ],
  },
  {
    id: 'entertainment',
    icons: [
      'film', 'tv', 'streaming', 'music', 'headphones', 'podcast', 'game', 'book', 'school', 'camera', 'art',
      'concert', 'theater', 'ticket',
    ],
  },
  {
    id: 'tech',
    icons: [
      'mail', 'message', 'computer', 'device', 'cloud', 'printer',
    ],
  },
  {
    id: 'personal',
    icons: [
      'pet', 'child', 'baby', 'couple', 'friends', 'toy', 'balloon', 'scissors', 'person', 'crown',
    ],
  },
  {
    id: 'money',
    icons: [
      'briefcase', 'coins', 'cash', 'wallet', 'chart', 'analytics', 'growth', 'crypto', 'bank', 'office',
      'insurance', 'doc', 'receipt', 'calendar', 'goal', 'sync', 'percent', 'charity',
    ],
  },
] as const;

export type CategoryIconName = (typeof CATEGORY_ICON_GROUPS)[number]['icons'][number];
