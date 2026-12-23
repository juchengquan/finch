// frontend/components/icons.tsx — barrel re-exporting lucide-react components
// with the same short names that the old <Icon name="..."> shim used. Each
// import has the form `export { LucideName as ShortName } from 'lucide-react'`
// so consumers can do `import { ChevU } from '@/components/icons'` and get
// the PascalCase-cased component.
//
// The barrel is the SOLE entry point for lucide icons in this codebase. Pages,
// dialogs, and primitives all import from here. lucide-react is the upstream
// dep; the barrel is the local typed surface.

export type { LucideIcon } from 'lucide-react';
export { Utensils as Fork } from 'lucide-react';
export { Home as Home } from 'lucide-react';
export { Car as Car } from 'lucide-react';
export { ShoppingBag as Bag } from 'lucide-react';
export { Film as Film } from 'lucide-react';
export { Heart as Heart } from 'lucide-react';
export { RefreshCw as Sync } from 'lucide-react';
export { MoreHorizontal as Dots } from 'lucide-react';
export { Plus as Plus } from 'lucide-react';
export { Search as Search } from 'lucide-react';
export { SlidersHorizontal as Filter } from 'lucide-react';
export { ChevronRight as Chev } from 'lucide-react';
export { ChevronLeft as ChevL } from 'lucide-react';
export { ChevronDown as ChevD } from 'lucide-react';
export { ChevronUp as ChevU } from 'lucide-react';
export { ArrowRight as ArrowR } from 'lucide-react';
export { ArrowUp as ArrowU } from 'lucide-react';
export { ArrowDown as ArrowD } from 'lucide-react';
export { Menu as Menu } from 'lucide-react';
export { Bell as Bell } from 'lucide-react';
export { Wallet as Wallet } from 'lucide-react';
export { ChartColumn as Chart } from 'lucide-react';
export { Settings as Cog } from 'lucide-react';
export { FileText as Doc } from 'lucide-react';
export { Target as Target } from 'lucide-react';
export { Tag as Tag } from 'lucide-react';
export { Tags as Tags } from 'lucide-react';
export { Split as Split } from 'lucide-react';
export { Pencil as Edit } from 'lucide-react';
export { Pencil as Pencil } from 'lucide-react';
export { Check as Check } from 'lucide-react';
export { X as X } from 'lucide-react';
export { Calendar as Calendar } from 'lucide-react';
export { Sparkles as Sparkle } from 'lucide-react';
export { Clock as Clock } from 'lucide-react';
export { Download as Download } from 'lucide-react';
export { Upload as Upload } from 'lucide-react';
export { ArrowRightLeft as Swap } from 'lucide-react';
export { Coins as Coins } from 'lucide-react';
export { Trash2 as Trash } from 'lucide-react';
export { Bookmark as Bookmark } from 'lucide-react';
export { Paperclip as Paperclip } from 'lucide-react';
export { Image as Photo } from 'lucide-react';
export { Folder as Folder } from 'lucide-react';
export { Banknote as Banknote } from 'lucide-react';
export { NotebookPen as Note } from 'lucide-react';
export { Eye as Eye } from 'lucide-react';
export { ShieldCheck as ShieldCheck } from 'lucide-react';
export { Brackets as Wrap } from 'lucide-react';
export { Copy as Copy } from 'lucide-react';
export { BadgeCheck as Seal } from 'lucide-react';
export { Archive as Archive } from 'lucide-react';
export { CircleDashed as CircleDashed } from 'lucide-react';
export { LayoutGrid as Grid } from 'lucide-react';
export { List as List } from 'lucide-react';
export { SlidersHorizontal as Sliders } from 'lucide-react';
export { Store as Store } from 'lucide-react';
export { TriangleAlert as Alert } from 'lucide-react';
export { CircleCheck as CircleCheck } from 'lucide-react';
export { SkipForward as SkipForward } from 'lucide-react';
export { Undo2 as Undo } from 'lucide-react';
export { Info as Info } from 'lucide-react';

// The rest of the category icons. A category stores an icon NAME; the native app
// offers all of these, and components/category-glyph.tsx maps name → component.
export {
  Baby,
  Bandage,
  BedDouble,
  Beer,
  Bike,
  Bitcoin,
  Blocks,
  BookOpen,
  Brain,
  Briefcase,
  BriefcaseMedical,
  Building2,
  Bus,
  Cake,
  Camera,
  Carrot,
  ChartPie,
  CirclePlay,
  CircleParking,
  Cloud,
  Coffee,
  CreditCard,
  Crown,
  CupSoda,
  Droplet,
  Dumbbell,
  Fish,
  Flame,
  Flower,
  Footprints,
  Fuel,
  Gamepad2,
  Gem,
  Gift,
  GlassWater,
  Globe,
  GraduationCap,
  HandHeart,
  Handbag,
  Headphones,
  HeartPulse,
  KeyRound,
  Landmark,
  Laptop,
  Leaf,
  Lightbulb,
  Luggage,
  Mail,
  Map as MapIcon,
  MessageCircle,
  Mic,
  Monitor,
  Motorbike,
  Mountain,
  Music,
  Package,
  Paintbrush,
  Palette,
  PartyPopper,
  PawPrint,
  Percent,
  PersonStanding,
  Phone,
  Pill,
  Plane,
  PlugZap,
  Podcast,
  Printer,
  Receipt,
  Scissors,
  Ship,
  Shirt,
  ShoppingCart,
  Smartphone,
  Sofa,
  Stethoscope,
  Tent,
  Theater,
  Ticket,
  TramFront,
  TreePine,
  TrendingUp,
  Trophy,
  Truck,
  Tv,
  Umbrella,
  User,
  Users,
  WashingMachine,
  Waves,
  Wifi,
  Wine,
  Wrench,
  Zap,
} from 'lucide-react';
export { GripVertical as Grip } from 'lucide-react';
