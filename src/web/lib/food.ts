/**
 * Which drawing goes with which dish.
 *
 * The dataset has no photographs, and a food app without food to look at is
 * a spreadsheet. So every dish gets a small illustration, chosen here from its
 * name. The menu is 46 dishes sold in several sizes ("Masala Dosa (Large)"),
 * so the size is dropped and the rest is looked up; a dish this table has
 * never heard of falls back on a word in its name, then on its kitchen's
 * cuisine, then on a covered plate. Pure, so it is tested.
 */

export type FoodArt =
  | "dosa"
  | "idli"
  | "vada"
  | "upma"
  | "rice"
  | "khichdi"
  | "biryani"
  | "curry"
  | "paratha"
  | "bhature"
  | "panipuri"
  | "bhel"
  | "sprouts"
  | "vadapav"
  | "dabeli"
  | "pavbhaji"
  | "roll"
  | "noodles"
  | "friedrice"
  | "wok"
  | "fish"
  | "crab"
  | "prawn"
  | "salad"
  | "grainbowl"
  | "jamun"
  | "rasmalai"
  | "custard"
  | "brownie"
  | "chikki"
  | "thali"
  | "cloche";

export interface Plating {
  art: FoodArt;
  /** Which version of the drawing: the gravy's colour, what is in the rice. */
  variant?: string;
  /** What the food sits on: a cream plate, or a banana leaf for the south. */
  base: "plate" | "leaf";
}

const plate = (art: FoodArt, variant?: string): Plating => ({ art, variant, base: "plate" });
const leaf = (art: FoodArt, variant?: string): Plating => ({ art, variant, base: "leaf" });

const BY_NAME: Record<string, Plating> = {
  "aloo paratha": plate("paratha"),
  "bhel puri": plate("bhel"),
  "butter chicken": plate("curry", "butter-chicken"),
  "chettinad chicken": leaf("curry", "chettinad"),
  "chicken kathi roll": plate("roll"),
  "chilli paneer": plate("wok", "chilli-paneer"),
  "chocolate brownie": plate("brownie"),
  "chole bhature": plate("bhature"),
  "crab masala": plate("crab"),
  dabeli: plate("dabeli"),
  "dal makhani": plate("curry", "dal"),
  "egg biryani": plate("biryani", "egg"),
  "egg fried rice": plate("friedrice", "egg"),
  "fish fry": leaf("fish"),
  "fruit custard": plate("custard"),
  "grilled chicken bowl": plate("grainbowl"),
  "gulab jamun": plate("jamun"),
  "hyderabadi chicken biryani": plate("biryani", "chicken"),
  "idli sambar": leaf("idli"),
  "jeera rice": plate("rice", "jeera"),
  "kadai paneer": plate("curry", "kadai"),
  "kung pao chicken": plate("wok", "kung-pao"),
  "lemon rice": leaf("rice", "lemon"),
  "masala dosa": leaf("dosa"),
  "medu vada": leaf("vada"),
  "millet khichdi": plate("khichdi"),
  "mutton biryani": plate("biryani", "mutton"),
  "mysore masala dosa": leaf("dosa", "mysore"),
  "paneer biryani": plate("biryani", "paneer"),
  "paneer butter masala": plate("curry", "paneer-butter"),
  "paneer tikka salad": plate("salad", "paneer"),
  "pani puri": plate("panipuri"),
  "pav bhaji": plate("pavbhaji"),
  "peanut chikki": plate("chikki"),
  "prawn curry": plate("prawn"),
  "quinoa salad": plate("salad", "quinoa"),
  rasmalai: plate("rasmalai"),
  "rava upma": leaf("upma"),
  "rogan josh": plate("curry", "rogan"),
  "schezwan fried rice": plate("friedrice", "schezwan"),
  "sprouts chaat": plate("sprouts"),
  "vada pav": plate("vadapav"),
  "veg dum biryani": plate("biryani", "veg"),
  "veg hakka noodles": plate("noodles"),
  "veg manchurian": plate("wok", "manchurian"),
  "veg thali": leaf("thali"),
};

/** A word in a name nobody listed, and the drawing closest to it. First match wins. */
const BY_WORD: Array<[RegExp, Plating]> = [
  [/biryani|pulao/, plate("biryani", "veg")],
  [/dosa|uttapam/, leaf("dosa")],
  [/idli/, leaf("idli")],
  [/vada pav/, plate("vadapav")],
  [/vada/, leaf("vada")],
  [/noodle|chow|hakka/, plate("noodles")],
  [/fried rice/, plate("friedrice", "egg")],
  [/rice/, plate("rice", "jeera")],
  [/paratha|roti|naan|kulcha/, plate("paratha")],
  [/roll|wrap|frankie/, plate("roll")],
  [/puri|chaat/, plate("panipuri")],
  [/pav/, plate("pavbhaji")],
  [/salad/, plate("salad", "quinoa")],
  [/bowl/, plate("grainbowl")],
  [/fish/, leaf("fish")],
  [/crab/, plate("crab")],
  [/prawn|shrimp/, plate("prawn")],
  [/jamun|halwa|laddu|ladoo/, plate("jamun")],
  [/brownie|cake|chocolate/, plate("brownie")],
  [/custard|kheer|ice cream|kulfi/, plate("custard")],
  [/chikki|barfi/, plate("chikki")],
  [/thali|meal/, leaf("thali")],
  [/manchurian|chilli|schezwan|kung pao/, plate("wok", "manchurian")],
  [/paneer/, plate("curry", "paneer-butter")],
  [/chicken|mutton|lamb/, plate("curry", "butter-chicken")],
  [/dal|curry|masala|korma/, plate("curry", "dal")],
];

const BY_CUISINE: Record<string, Plating> = {
  "south indian": leaf("dosa"),
  chinese: plate("noodles"),
  "street food": plate("panipuri"),
  healthy: plate("salad", "quinoa"),
  "north indian": plate("curry", "paneer-butter"),
  seafood: leaf("fish"),
  biryani: plate("biryani", "chicken"),
  desserts: plate("jamun"),
};

const SIZE = /\s*\((combo|large|regular|special)\)\s*$/i;

/** "Masala Dosa (Large)" is a Masala Dosa. */
export function baseDishName(name: string): string {
  let out = name.trim();
  while (SIZE.test(out)) out = out.replace(SIZE, "");
  return out;
}

/** The drawing for a dish. */
export function platingFor(name: string, cuisine?: string): Plating {
  const key = baseDishName(name)
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*$/, "") // "Veg Thali (Coastal)"
    .trim();
  const exact = BY_NAME[key];
  if (exact) return exact;
  for (const [word, plating] of BY_WORD) if (word.test(key)) return plating;
  return platingForCuisine(cuisine) ?? plate("cloche");
}

/** The drawing that stands for a whole kitchen. */
export function platingForCuisine(cuisine: string | undefined): Plating | null {
  return (cuisine && BY_CUISINE[cuisine.trim().toLowerCase()]) || null;
}

/** One dish of each kind, in an order that looks good in a row: for the landing page's spread. */
export const SPREAD: readonly string[] = [
  "Masala Dosa",
  "Hyderabadi Chicken Biryani",
  "Pani Puri",
  "Paneer Butter Masala",
  "Veg Hakka Noodles",
  "Gulab Jamun",
  "Idli Sambar",
  "Fish Fry",
  "Vada Pav",
  "Chole Bhature",
  "Quinoa Salad",
  "Rasmalai",
  "Prawn Curry",
  "Aloo Paratha",
  "Schezwan Fried Rice",
  "Pav Bhaji",
  "Medu Vada",
  "Chocolate Brownie",
];
