'use client';

import {
  Baby, Bag, Bandage, Banknote, BedDouble, Beer, Bike, Bitcoin, Blocks, BookOpen, Brain, Briefcase, BriefcaseMedical,
  Building2, Bus, Cake, Calendar, Camera, Car, Carrot, Chart, ChartPie, CircleParking, CirclePlay, Cloud, Coffee, Coins,
  CreditCard, Crown, CupSoda, Doc, Droplet, Dumbbell, Eye, Film, Fish, Flame, Flower, Footprints, Fork, Fuel, Gamepad2,
  Gem, Gift, GlassWater, Globe, GraduationCap, Handbag, HandHeart, Headphones, Heart, HeartPulse, Home, KeyRound,
  Landmark, Laptop, Leaf, Lightbulb, Luggage, Mail, MapIcon, MessageCircle, Mic, Monitor, Motorbike, Mountain, Music,
  Package, Paintbrush, Palette, PartyPopper, PawPrint, Percent, PersonStanding, Phone, Pill, Plane, PlugZap, Podcast,
  Printer, Receipt, Scissors, ShieldCheck, Ship, Shirt, ShoppingCart, Sliders, Smartphone, Sofa, Sparkle, Stethoscope,
  Swap, Sync, Tag, Target, Tent, Theater, Ticket, TramFront, Trash, TreePine, TrendingUp, Trophy, Truck, Tv, Umbrella,
  User, Users, Wallet, WashingMachine, Waves, Wifi, Wine, Wrench, Zap,
} from '@/components/icons';
import type { AmountKind } from '@/lib/amount';
import type { CategoryIconName } from '@/lib/category-icons';
import { cn } from '@/lib/utils';

// Every icon name either app can store on a category (the native app's
// `CategoryIcon`, Icons.swift) → its lucide counterpart. An unknown or missing
// name draws the tag, as it does there: `CATEGORY_ICON[name] ?? Tag`. The names are
// lib/category-icons.ts's, all of them or this doesn't compile.
export const CATEGORY_ICON: Record<string, typeof Tag | undefined> = {
  // Food & drink
  fork: Fork, cup: Coffee, mug: Beer, cart: ShoppingCart, wineglass: Wine, takeout: CupSoda, fish: Fish, carrot: Carrot,
  leaf: Leaf, water: GlassWater, cake: Cake,
  // Shopping
  bag: Bag, handbag: Handbag, tshirt: Shirt, jewelry: Gem, gift: Gift, giftcard: Gift, tag: Tag, sparkles: Sparkle,
  creditcard: CreditCard, laptop: Laptop, box: Package,
  // Transport
  car: Car, fuel: Fuel, charging: PlugZap, plane: Plane, tram: TramFront, bus: Bus, ferry: Ship, bike: Bike,
  scooter: Motorbike, truck: Truck, parking: CircleParking,
  // Travel
  hotel: BedDouble, suitcase: Luggage, map: MapIcon, beach: Umbrella, mountain: Mountain, globe: Globe, tent: Tent,
  // Home & bills
  home: Home, key: KeyRound, bolt: Zap, drop: Droplet, flame: Flame, wifi: Wifi, phone: Phone, wrench: Wrench,
  paint: Paintbrush, sofa: Sofa, light: Lightbulb, washer: WashingMachine, tree: TreePine, trash: Trash,
  // Health & fitness
  heart: Heart, pills: Pill, cross: BriefcaseMedical, bandage: Bandage, stethoscope: Stethoscope, checkup: HeartPulse,
  vision: Eye, dumbbell: Dumbbell, run: Footprints, swim: Waves, yoga: PersonStanding, wellness: Flower, mental: Brain,
  sports: Trophy,
  // Entertainment
  film: Film, tv: Tv, streaming: CirclePlay, music: Music, headphones: Headphones, podcast: Podcast, game: Gamepad2,
  book: BookOpen, school: GraduationCap, camera: Camera, art: Palette, concert: Mic, theater: Theater, ticket: Ticket,
  // Tech
  mail: Mail, message: MessageCircle, computer: Monitor, device: Smartphone, cloud: Cloud, printer: Printer,
  // Personal
  pet: PawPrint, child: Users, baby: Baby, couple: Users, friends: Users, toy: Blocks, balloon: PartyPopper,
  scissors: Scissors, person: User, crown: Crown,
  // Money & work
  briefcase: Briefcase, coins: Coins, cash: Banknote, wallet: Wallet, chart: ChartPie, analytics: Chart,
  growth: TrendingUp, crypto: Bitcoin, bank: Landmark, office: Building2, insurance: ShieldCheck, doc: Doc,
  receipt: Receipt, calendar: Calendar, goal: Target, sync: Sync, percent: Percent, charity: HandHeart,
} satisfies Record<CategoryIconName, typeof Tag>;

/**
 * The leading glyph of a money row: the category's icon in its colour. A
 * transfer and an adjustment always show their own symbol, in the colour of
 * their stripe; a row with no category shows a grey tag. Decorative: the row's
 * title says the same in words.
 */
export function CategoryGlyph({
  icon,
  color,
  kind,
  dimmed,
  size = 20,
  className,
}: {
  icon?: string | null;
  /** The category's colour; omit when the row has no category. */
  color?: string | null;
  kind?: AmountKind;
  /** A pending row's glyph is faded until the row is confirmed. */
  dimmed?: boolean;
  size?: number;
  className?: string;
}) {
  const own = kind === 'transfer' ? Swap : kind === 'adjustment' ? Sliders : null;
  const Glyph = own ?? ((color && icon && CATEGORY_ICON[icon]) || Tag);
  return (
    <span
      aria-hidden
      className={cn(
        'flex w-6 shrink-0 items-center justify-center',
        kind === 'transfer' ? 'text-chart-4' : 'text-muted-foreground',
        dimmed && 'opacity-55',
        className,
      )}
      style={own || !color ? undefined : { color }}
    >
      {/* Filled with a wash of its own colour, so a thin outline still reads as
          a coloured symbol next to the title. */}
      <Glyph size={size} strokeWidth={1.9} fill="currentColor" fillOpacity={own ? 0 : 0.22} />
    </span>
  );
}
