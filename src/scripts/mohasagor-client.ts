import "dotenv/config";

export const MOHASAGOR_BASE_URL = "https://mohasagor.com";
export const MOHASAGOR_PAGE_DELAY_MS = 13_000; // Max 5 req/min rate limit

export interface MohasagorProductImage {
  id: number;
  product_id: number;
  product_image: string;
}

export interface MohasagorProduct {
  id: number;
  name: string;
  product_code: number;
  category: string;
  thumbnail_img: string;
  slug: string;
  price: number;
  sale_price: number;
  details: string | null;
  details_html: string | null;
  status: string;
  stock_status: string;
  in_stock: boolean;
  available: boolean;
  video_url: string | null;
  product_images?: MohasagorProductImage[];
}

export interface MohasagorProductPageResponse {
  status: number;
  current_page: number;
  last_page: number;
  per_page: number;
  total: number;
  products: MohasagorProduct[];
}

export interface MohasagorAvailabilityItem {
  product_code: number;
  name: string;
  available: boolean;
  in_stock: boolean;
  stock_status: string;
  status: string;
  your_price: number;
  regular_price: number;
  suggested_price: number;
  updated_at: string;
}

export interface MohasagorAvailabilityResponse {
  status: boolean;
  data: MohasagorAvailabilityItem[];
  not_found: number[];
}

export function getMohasagorCredentials(): { apiKey: string; secretKey: string } {
  const apiKey = process.env.MOHASAGOR_API_KEY?.trim();
  const secretKey = process.env.MOHASAGOR_SECRET_KEY?.trim();

  if (!apiKey || !secretKey) {
    throw new Error(
      "Missing MOHASAGOR_API_KEY or MOHASAGOR_SECRET_KEY in backend/.env",
    );
  }
  return { apiKey, secretKey };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchMohasagorJson<T>(
  path: string,
  creds: { apiKey: string; secretKey: string },
  retryOn429 = true,
): Promise<T> {
  const url = `${MOHASAGOR_BASE_URL}${path}`;
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "api-key": creds.apiKey,
      "secret-key": creds.secretKey,
    },
  });

  if (res.status === 429 && retryOn429) {
    console.warn(`[Mohasagor] 429 rate-limited on ${path}; waiting 65s...`);
    await sleep(65_000);
    return fetchMohasagorJson<T>(path, creds, false);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Mohasagor API ${res.status} on ${path}: ${body}`);
  }

  return (await res.json()) as T;
}

export interface SubcategoryRule {
  name: string;
  slug: string;
  keywords: RegExp;
}

const SUBCATEGORY_RULES: SubcategoryRule[] = [
  {
    name: "Earbuds",
    slug: "earbuds",
    keywords: /\b(earbud|earbuds|tws|airpod|airpods|wireless bud)\b/i,
  },
  {
    name: "Audio",
    slug: "audio",
    keywords:
      /\b(speaker|soundbar|headphone|headphones|neckband|earphone|earphones|microphone|mic|boya|karaoke|headset)\b/i,
  },
  {
    name: "Smart Watch",
    slug: "smart-watch",
    keywords:
      /\b(smart\s?watch|smartwatch|fitness band|amoled|bluetooth call|t800|t900|hk8|hk9|hw\d+|haylou|amazfit|colmi|kieslect|mibro|watch\s?ultra)\b/i,
  },
  {
    name: "Watches",
    slug: "watches",
    keywords:
      /\b(watch|watches|wristwatch|chronograph|quartz|curren|naviforce|skmei|poedagar|olevs|casio)\b/i,
  },
  {
    name: "Power & Charging",
    slug: "power-charging",
    keywords:
      /\b(power\s?bank|powerbank|charger|adapter|gan|fast charg|type-c|usb cable|data cable|extension|power strip|surge|charging dock|wireless charger)\b/i,
  },
  {
    name: "Camera & Security",
    slug: "camera-security",
    keywords:
      /\b(cctv|ip camera|wifi camera|security cam|dash cam|action cam|camera|doorbell|webcam)\b/i,
  },
  {
    name: "Content Creation",
    slug: "content-creation",
    keywords:
      /\b(vlog|ring light|selfie stick|tripod|gimbal|stabilizer|softbox|boom arm|green screen|broadcast|live stand)\b/i,
  },
  {
    name: "Computer Tools",
    slug: "computer-tools",
    keywords:
      /\b(mouse|keyboard|ssd|nvme|pendrive|flash drive|usb hub|card reader|laptop|cooling pad|mousepad|router|wifi|monitor|hdmi|vga)\b/i,
  },
  {
    name: "Light & Lamp",
    slug: "light-lamp",
    keywords:
      /\b(lamp|led light|night light|desk light|table lamp|torch|flashlight|lantern|rgb light|emergency light)\b/i,
  },
  {
    name: "Fan & Cooling",
    slug: "fan-cooling",
    keywords:
      /\b(fan|mini fan|neck fan|table fan|air cooler|humidifier|mist)\b/i,
  },
  {
    name: "Trimmer & Shaver",
    slug: "trimmer-shaver",
    keywords: /\b(trimmer|shaver|clipper|groomer|epilator|hair dryer|straightener)\b/i,
  },
  {
    name: "Mobile Accessories",
    slug: "mobile-accessories",
    keywords:
      /\b(phone holder|mobile stand|phone stand|otg|phone cooler|gaming trigger|finger sleeve|stylus|pop socket|screen protector|car mount)\b/i,
  },
];

const CROSS_CATEGORY_TECH_KEYWORDS =
  /\b(smart\s?watch|smartwatch|watch|watches|wristwatch|earbud|earbuds|tws|airpod|airpods|headphone|headphones|earphone|earphones|neckband|speaker|soundbar|microphone|boya|power\s?bank|powerbank|charger|adapter|type-c|usb|trimmer|shaver|clipper|hair dryer|straightener|cctv|ip camera|wifi camera|webcam|dash cam|action cam|tripod|gimbal|ring light|selfie stick|mouse|keyboard|ssd|pendrive|router|projector|table lamp|night light|desk lamp|torch|flashlight|mini fan|neck fan|rechargeable fan|humidifier|massager|bluetooth|gaming|headset|electric kettle|hair curler)\b/i;

const FASHION_FALSE_POSITIVE =
  /\b(digital print|smart casual|smart shirt|smart pant|smart polo|t-shirt|panjabi|sharee|saree|kurti|lehenga|hoodie|jacket|jeans|sneaker|shoe|sandal|hijab|abaya|burqa)\b/i;

export function isTechOrWatchProduct(product: MohasagorProduct): boolean {
  const cat = (product.category ?? "").trim().toLowerCase();
  if (cat.includes("gadget") || cat.includes("electronic")) {
    return true;
  }
  const name = product.name ?? "";
  if (FASHION_FALSE_POSITIVE.test(name) && !/\b(watch|smart\s?watch)\b/i.test(name)) {
    return false;
  }
  return CROSS_CATEGORY_TECH_KEYWORDS.test(name);
}

export function classifyGadgetSubcategory(productName: string): {
  name: string;
  slug: string;
} {
  for (const rule of SUBCATEGORY_RULES) {
    if (rule.keywords.test(productName)) {
      return { name: rule.name, slug: rule.slug };
    }
  }
  return { name: "Home Gadgets", slug: "home-gadgets" };
}
