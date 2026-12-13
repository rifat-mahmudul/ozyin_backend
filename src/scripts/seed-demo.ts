import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import app from "../app/app.js";
import { env } from "../config/env.config.js";
import {
  CheckoutStatus,
  DeliveryZone,
  ExpenseCategory,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  ProductStatus,
  UserRole,
  UserStatus,
} from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { signAccessToken } from "../modules/auth/auth.tokens.js";

type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

interface ApiEnvelope<T = unknown> {
  success: boolean;
  message: string;
  data?: T;
  errors?: Array<{ field: string; message: string }>;
}

const daysAgo = (days: number, hourOffset = 11): Date => {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(hourOffset, 15, 0, 0);
  return d;
};

const hoursAgo = (hours: number): Date =>
  new Date(Date.now() - hours * 60 * 60 * 1000);

const hoursFromNow = (hours: number): Date =>
  new Date(Date.now() + hours * 60 * 60 * 1000);

const makeApiClient = (baseUrl: string) => {
  return async <T = Record<string, unknown>>(
    method: HttpMethod,
    path: string,
    token: string,
    body?: unknown,
  ): Promise<T> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json()) as ApiEnvelope<T>;
    if (!res.ok || !json.success) {
      const detail = json.errors
        ? ` (${json.errors.map((e) => `${e.field}: ${e.message}`).join("; ")})`
        : "";
      throw new Error(
        `API ${method} ${path} failed [${res.status}]: ${json.message}${detail}`,
      );
    }
    return (json.data ?? {}) as T;
  };
};

interface DemoUserSeed {
  key: string;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  division: string;
  district: string;
  area: string;
  street: string;
  postalCode: string;
  deliveryZone: DeliveryZone;
}

const DEMO_CUSTOMERS: DemoUserSeed[] = [
  {
    key: "tanvir",
    name: "Tanvir Ahmed",
    email: "tanvir.ahmed@ozyin-demo.com",
    phone: "01711001122",
    role: UserRole.USER,
    division: "Dhaka",
    district: "Dhaka",
    area: "Banani",
    street: "House 24, Road 11, Block F, Banani",
    postalCode: "1213",
    deliveryZone: DeliveryZone.INSIDE_DHAKA,
  },
  {
    key: "nusrat",
    name: "Nusrat Jahan",
    email: "nusrat.jahan@ozyin-demo.com",
    phone: "01812002233",
    role: UserRole.USER,
    division: "Dhaka",
    district: "Dhaka",
    area: "Dhanmondi",
    street: "Flat 4B, House 18, Road 9/A, Dhanmondi",
    postalCode: "1209",
    deliveryZone: DeliveryZone.INSIDE_DHAKA,
  },
  {
    key: "rafiq",
    name: "Rafiqul Islam",
    email: "rafiq.islam@ozyin-demo.com",
    phone: "01913003344",
    role: UserRole.USER,
    division: "Chattogram",
    district: "Chattogram",
    area: "Nasirabad",
    street: "Plot 45, CDA Avenue, East Nasirabad",
    postalCode: "4000",
    deliveryZone: DeliveryZone.OUTSIDE_DHAKA,
  },
  {
    key: "farhana",
    name: "Farhana Kabir",
    email: "farhana.kabir@ozyin-demo.com",
    phone: "01614004455",
    role: UserRole.USER,
    division: "Dhaka",
    district: "Dhaka",
    area: "Uttara Sector 7",
    street: "House 12, Road 14, Sector 7, Uttara",
    postalCode: "1230",
    deliveryZone: DeliveryZone.INSIDE_DHAKA,
  },
  {
    key: "mehedi",
    name: "Mehedi Hasan",
    email: "mehedi.hasan@ozyin-demo.com",
    phone: "01715005566",
    role: UserRole.USER,
    division: "Sylhet",
    district: "Sylhet",
    area: "Zindabazar",
    street: "Al-Hamra Shopping City Lane, Zindabazar",
    postalCode: "3100",
    deliveryZone: DeliveryZone.OUTSIDE_DHAKA,
  },
  {
    key: "sadia",
    name: "Sadia Rahman",
    email: "sadia.rahman@ozyin-demo.com",
    phone: "01816006677",
    role: UserRole.USER,
    division: "Dhaka",
    district: "Dhaka",
    area: "Mirpur DOHS",
    street: "Road 5, Avenue 2, Mirpur DOHS",
    postalCode: "1216",
    deliveryZone: DeliveryZone.INSIDE_DHAKA,
  },
];

async function run() {
  if (env.NODE_ENV === "production") {
    throw new Error("Refusing to seed demo data when NODE_ENV=production.");
  }

  let admin = await prisma.user.findFirst({
    where: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true, role: true, tokenVersion: true, name: true },
  });

  if (!admin) {
    const hash = await bcrypt.hash("Admin1234!", 12);
    admin = await prisma.user.create({
      data: {
        name: "OZYIN Admin",
        email: "admin@ozyin.com",
        phone: "01700000001",
        password: hash,
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
        emailVerifiedAt: new Date(),
      },
      select: { id: true, email: true, role: true, tokenVersion: true, name: true },
    });
    console.log(`Created fallback ADMIN: ${admin.email} (Password: Admin1234!)`);
  } else {
    console.log(`Using existing ADMIN: ${admin.email} (${admin.name})`);
  }

  const adminToken = signAccessToken(admin.id, admin.role, admin.tokenVersion);

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
  const api = makeApiClient(baseUrl);

  try {
    console.log(`API seeding server listening at ${baseUrl}`);

    // 1. Store settings
    await api("PATCH", "/settings", adminToken, {
      storeName: "OZYIN",
      currency: "BDT",
      insideDhakaDeliveryCharge: 60,
      outsideDhakaDeliveryCharge: 120,
      codEnabled: true,
      advancePaymentEnabled: true,
      requireAdvanceDeliveryCharge: false,
      bkashNumber: "01711000111",
      nagadNumber: "01811000222",
      manualPaymentInstructions:
        "Send Money to bKash 01711000111 or Nagad 01811000222 and enter the Transaction ID at checkout.",
      freeDeliveryThreshold: 15000,
      maxOrderQuantity: 10,
      maxCodOrderAmount: 50000,
      maxOtpResendsPerSession: 3,
      blockTorTraffic: true,
    });
    console.log("1/12 Store settings updated via PATCH /settings");

    // 2. Demo Moderator & Customers
    const modEmail = "moderator@ozyin.com";
    const existingMod = await prisma.user.findUnique({ where: { email: modEmail } });
    if (!existingMod) {
      await api("POST", "/users/staff", adminToken, {
        name: "Nabil Karim",
        email: modEmail,
        phone: "01799000101",
        password: "Moderator123!",
        role: UserRole.MODERATOR,
      });
    }

    const customerPasswordHash = await bcrypt.hash("Customer123!", 12);
    const customersByKey = new Map<
      string,
      DemoUserSeed & { id: string; token: string }
    >();

    for (const c of DEMO_CUSTOMERS) {
      let user = await prisma.user.findUnique({ where: { email: c.email } });
      if (!user) {
        user = await prisma.user.create({
          data: {
            name: c.name,
            email: c.email,
            phone: c.phone,
            password: customerPasswordHash,
            role: UserRole.USER,
            status: UserStatus.ACTIVE,
            emailVerifiedAt: new Date(),
            phoneVerifiedAt: new Date(),
          },
        });
      }
      const existingAddr = await prisma.address.findFirst({
        where: { userId: user.id },
      });
      if (!existingAddr) {
        await prisma.address.create({
          data: {
            userId: user.id,
            fullName: c.name,
            phone: c.phone,
            division: c.division,
            district: c.district,
            area: c.area,
            street: c.street,
            postalCode: c.postalCode,
            addressType: "HOME",
            isDefault: true,
          },
        });
      }
      customersByKey.set(c.key, {
        ...c,
        id: user.id,
        token: signAccessToken(user.id, user.role, user.tokenVersion),
      });
    }
    console.log(`2/12 Moderator + ${customersByKey.size} BD customer accounts ready`);

    // 3. Brands
    const brandSeeds = [
      {
        name: "Apple",
        slug: "apple",
        description: "Flagship smartphones, laptops, and personal audio hardware.",
        logo: "https://cdn.dummyjson.com/product-images/smartphones/iphone-13-pro/thumbnail.webp",
      },
      {
        name: "Asus",
        slug: "asus",
        description: "High-performance creator laptops and dual-screen workstations.",
        logo: "https://cdn.dummyjson.com/product-images/laptops/asus-zenbook-pro-dual-screen-laptop/thumbnail.webp",
      },
      {
        name: "Rolex",
        slug: "rolex",
        description: "Swiss luxury timepieces crafted for timeless precision.",
        logo: "https://cdn.dummyjson.com/product-images/mens-watches/rolex-cellini-moonphase/thumbnail.webp",
      },
      {
        name: "Nike",
        slug: "nike",
        description: "Iconic athletic footwear and street-culture sneakers.",
        logo: "https://cdn.dummyjson.com/product-images/mens-shoes/nike-air-jordan-1-red-and-black/thumbnail.webp",
      },
      {
        name: "Puma",
        slug: "puma",
        description: "Sport-inspired lifestyle trainers and casual kicks.",
        logo: "https://cdn.dummyjson.com/product-images/mens-shoes/puma-future-rider-trainers/thumbnail.webp",
      },
      {
        name: "Chanel",
        slug: "chanel",
        description: "Curated designer fragrances and signature eyewear.",
        logo: "https://cdn.dummyjson.com/product-images/fragrances/chanel-coco-noir-eau-de/thumbnail.webp",
      },
    ];

    const brandIds = new Map<string, string>();
    for (const b of brandSeeds) {
      const existing = await prisma.brand.findUnique({ where: { slug: b.slug } });
      if (existing) {
        brandIds.set(b.slug, existing.id);
      } else {
        const res = await api<{ brand: { id: string } }>(
          "POST",
          "/brands",
          adminToken,
          { ...b, isActive: true },
        );
        brandIds.set(b.slug, res.brand.id);
      }
    }
    console.log(`3/12 ${brandIds.size} Brands ensured via POST /brands`);

    // 4. Categories (Parent + Subcategories)
    const parentCategorySeeds = [
      {
        name: "Electronics & Tech",
        slug: "electronics-tech",
        description: "Smartphones, laptops, wireless audio, and smart gear.",
        image:
          "https://cdn.dummyjson.com/product-images/laptops/apple-macbook-pro-14-inch-space-grey/thumbnail.webp",
        sortOrder: 1,
      },
      {
        name: "Fashion & Lifestyle",
        slug: "fashion-lifestyle",
        description: "Luxury watches, sneakers, eyewear, and fragrances.",
        image:
          "https://cdn.dummyjson.com/product-images/mens-watches/rolex-cellini-date-black-dial/thumbnail.webp",
        sortOrder: 2,
      },
    ];

    const categoryIds = new Map<string, string>();
    for (const c of parentCategorySeeds) {
      const existing = await prisma.category.findUnique({ where: { slug: c.slug } });
      if (existing) {
        categoryIds.set(c.slug, existing.id);
      } else {
        const res = await api<{ category: { id: string } }>(
          "POST",
          "/categories",
          adminToken,
          { ...c, isActive: true },
        );
        categoryIds.set(c.slug, res.category.id);
      }
    }

    const childCategorySeeds = [
      {
        name: "Smartphones",
        slug: "smartphones",
        description: "Official flagship smartphones with warranty.",
        image:
          "https://cdn.dummyjson.com/product-images/smartphones/iphone-13-pro/thumbnail.webp",
        parentSlug: "electronics-tech",
        sortOrder: 1,
      },
      {
        name: "Laptops",
        slug: "laptops",
        description: "Pro creator laptops and ultrabooks.",
        image:
          "https://cdn.dummyjson.com/product-images/laptops/apple-macbook-pro-14-inch-space-grey/thumbnail.webp",
        parentSlug: "electronics-tech",
        sortOrder: 2,
      },
      {
        name: "Audio & Accessories",
        slug: "audio-accessories",
        description: "Wireless headphones, speakers, and fast chargers.",
        image:
          "https://cdn.dummyjson.com/product-images/mobile-accessories/apple-airpods-max-silver/thumbnail.webp",
        parentSlug: "electronics-tech",
        sortOrder: 3,
      },
      {
        name: "Luxury Watches",
        slug: "luxury-watches",
        description: "Dress watches and collector chronographs.",
        image:
          "https://cdn.dummyjson.com/product-images/mens-watches/brown-leather-belt-watch/thumbnail.webp",
        parentSlug: "fashion-lifestyle",
        sortOrder: 1,
      },
      {
        name: "Sneakers & Footwear",
        slug: "sneakers-footwear",
        description: "Authentic street sneakers and everyday trainers.",
        image:
          "https://cdn.dummyjson.com/product-images/mens-shoes/nike-air-jordan-1-red-and-black/thumbnail.webp",
        parentSlug: "fashion-lifestyle",
        sortOrder: 2,
      },
      {
        name: "Sunglasses & Fragrances",
        slug: "sunglasses-fragrances",
        description: "Polarized sunglasses and signature eau de parfum.",
        image:
          "https://cdn.dummyjson.com/product-images/sunglasses/black-sun-glasses/thumbnail.webp",
        parentSlug: "fashion-lifestyle",
        sortOrder: 3,
      },
    ];

    for (const c of childCategorySeeds) {
      const existing = await prisma.category.findUnique({ where: { slug: c.slug } });
      if (existing) {
        categoryIds.set(c.slug, existing.id);
      } else {
        const res = await api<{ category: { id: string } }>(
          "POST",
          "/categories",
          adminToken,
          {
            name: c.name,
            slug: c.slug,
            description: c.description,
            image: c.image,
            parentId: categoryIds.get(c.parentSlug),
            sortOrder: c.sortOrder,
            isActive: true,
          },
        );
        categoryIds.set(c.slug, res.category.id);
      }
    }
    console.log(`4/12 ${categoryIds.size} Categories ensured via POST /categories`);

    // 5. Products + Variants + Images + Stock
    interface ProductSeedSpec {
      slug: string;
      name: string;
      shortDescription: string;
      description: string;
      status: ProductStatus;
      isFeatured: boolean;
      categorySlug: string;
      brandSlug: string;
      images: Array<{ url: string; altText: string; isPrimary: boolean; sortOrder: number }>;
      variants: Array<{
        name: string;
        sku: string;
        price: number;
        compareAtPrice?: number;
        costPrice: number;
        attributes: Record<string, string>;
        isDefault: boolean;
        quantity: number;
        lowStockThreshold: number;
      }>;
    }

    const productSeeds: ProductSeedSpec[] = [
      {
        slug: "apple-iphone-13-pro",
        name: "Apple iPhone 13 Pro",
        shortDescription: "ProMotion 120Hz Super Retina XDR display with triple Pro camera system.",
        description:
          "Official factory-unlocked Apple iPhone 13 Pro featuring A15 Bionic chip, ceramic shield front, and cinematic video stabilization.",
        status: ProductStatus.ACTIVE,
        isFeatured: true,
        categorySlug: "smartphones",
        brandSlug: "apple",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/smartphones/iphone-13-pro/1.webp",
            altText: "Apple iPhone 13 Pro front and back view",
            isPrimary: true,
            sortOrder: 0,
          },
          {
            url: "https://cdn.dummyjson.com/product-images/smartphones/iphone-13-pro/2.webp",
            altText: "Apple iPhone 13 Pro camera module",
            isPrimary: false,
            sortOrder: 1,
          },
        ],
        variants: [
          {
            name: "128GB Graphite",
            sku: "APL-IP13P-128G",
            price: 108500,
            compareAtPrice: 116000,
            costPrice: 92000,
            attributes: { Storage: "128GB", Color: "Graphite" },
            isDefault: true,
            quantity: 28,
            lowStockThreshold: 5,
          },
          {
            name: "256GB Sierra Blue",
            sku: "APL-IP13P-256B",
            price: 122000,
            compareAtPrice: 129000,
            costPrice: 104000,
            attributes: { Storage: "256GB", Color: "Sierra Blue" },
            isDefault: false,
            quantity: 16,
            lowStockThreshold: 4,
          },
        ],
      },
      {
        slug: "apple-macbook-pro-14-space-grey",
        name: "Apple MacBook Pro 14\" Space Grey",
        shortDescription: "Liquid Retina XDR display powerhouse built for studio & engineering workflows.",
        description:
          "MacBook Pro 14-inch delivers silent thermal performance, all-day battery life, MagSafe 3 fast charging, and studio-quality mics.",
        status: ProductStatus.ACTIVE,
        isFeatured: true,
        categorySlug: "laptops",
        brandSlug: "apple",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/laptops/apple-macbook-pro-14-inch-space-grey/1.webp",
            altText: "MacBook Pro 14 Space Grey",
            isPrimary: true,
            sortOrder: 0,
          },
          {
            url: "https://cdn.dummyjson.com/product-images/laptops/apple-macbook-pro-14-inch-space-grey/2.webp",
            altText: "MacBook Pro 14 keyboard view",
            isPrimary: false,
            sortOrder: 1,
          },
        ],
        variants: [
          {
            name: "16GB RAM / 512GB SSD",
            sku: "APL-MBP14-512",
            price: 198000,
            compareAtPrice: 212000,
            costPrice: 172000,
            attributes: { Memory: "16GB", Storage: "512GB" },
            isDefault: true,
            quantity: 14,
            lowStockThreshold: 3,
          },
          {
            name: "32GB RAM / 1TB SSD",
            sku: "APL-MBP14-1TB",
            price: 235000,
            compareAtPrice: 249000,
            costPrice: 205000,
            attributes: { Memory: "32GB", Storage: "1TB" },
            isDefault: false,
            quantity: 8,
            lowStockThreshold: 2,
          },
        ],
      },
      {
        slug: "asus-zenbook-pro-dual-screen",
        name: "Asus Zenbook Pro Dual Screen Laptop",
        shortDescription: "4K OLED ScreenPad Plus workstation for creators and multitasking pros.",
        description:
          "Equipped with secondary tilting touch display, Pantone-validated OLED panel, and precision cooling for heavy editing.",
        status: ProductStatus.ACTIVE,
        isFeatured: false,
        categorySlug: "laptops",
        brandSlug: "asus",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/laptops/asus-zenbook-pro-dual-screen-laptop/1.webp",
            altText: "Asus Zenbook Pro Dual Screen",
            isPrimary: true,
            sortOrder: 0,
          },
          {
            url: "https://cdn.dummyjson.com/product-images/laptops/asus-zenbook-pro-dual-screen-laptop/2.webp",
            altText: "Asus Zenbook Pro tilted display",
            isPrimary: false,
            sortOrder: 1,
          },
        ],
        variants: [
          {
            name: "16GB / 1TB Celestial Blue",
            sku: "ASU-ZBP-DUO1",
            price: 168000,
            compareAtPrice: 178000,
            costPrice: 142000,
            attributes: { Memory: "16GB", Color: "Celestial Blue" },
            isDefault: true,
            quantity: 11,
            lowStockThreshold: 3,
          },
        ],
      },
      {
        slug: "apple-airpods-max-silver",
        name: "Apple AirPods Max Silver",
        shortDescription: "High-fidelity over-ear ANC headphones with spatial audio.",
        description:
          "Custom-built driver, knit mesh canopy, memory foam ear cushions, and industry-leading Active Noise Cancellation.",
        status: ProductStatus.ACTIVE,
        isFeatured: true,
        categorySlug: "audio-accessories",
        brandSlug: "apple",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/mobile-accessories/apple-airpods-max-silver/1.webp",
            altText: "Apple AirPods Max Silver",
            isPrimary: true,
            sortOrder: 0,
          },
        ],
        variants: [
          {
            name: "Silver Aluminum",
            sku: "APL-APM-SLV",
            price: 64500,
            compareAtPrice: 69900,
            costPrice: 53000,
            attributes: { Color: "Silver" },
            isDefault: true,
            quantity: 22,
            lowStockThreshold: 5,
          },
          {
            name: "Space Grey",
            sku: "APL-APM-GRY",
            price: 64500,
            compareAtPrice: 69900,
            costPrice: 53000,
            attributes: { Color: "Space Grey" },
            isDefault: false,
            quantity: 12,
            lowStockThreshold: 4,
          },
        ],
      },
      {
        slug: "apple-airpods-wireless",
        name: "Apple AirPods Wireless",
        shortDescription: "Effortless all-day wireless earbuds with MagSafe charging case.",
        description:
          "Crisp balanced audio, instant Apple ecosystem pairing, sweat-resistant design, and up to 30 hours of listening time.",
        status: ProductStatus.ACTIVE,
        isFeatured: true,
        categorySlug: "audio-accessories",
        brandSlug: "apple",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/mobile-accessories/apple-airpods/1.webp",
            altText: "Apple AirPods in case",
            isPrimary: true,
            sortOrder: 0,
          },
          {
            url: "https://cdn.dummyjson.com/product-images/mobile-accessories/apple-airpods/2.webp",
            altText: "Apple AirPods pair",
            isPrimary: false,
            sortOrder: 1,
          },
        ],
        variants: [
          {
            name: "White + MagSafe Case",
            sku: "APL-AP3-WHT",
            price: 18900,
            compareAtPrice: 21500,
            costPrice: 14500,
            attributes: { Color: "White" },
            isDefault: true,
            quantity: 42,
            lowStockThreshold: 8,
          },
        ],
      },
      {
        slug: "apple-airpower-wireless-charger",
        name: "Apple AirPower Multi-Device Charger",
        shortDescription: "Sleek Qi wireless charging pad for phone, watch, and earbuds simultaneously.",
        description:
          "Minimalist matte wireless charging mat engineered with smart coil alignment and thermal protection.",
        status: ProductStatus.ACTIVE,
        isFeatured: false,
        categorySlug: "audio-accessories",
        brandSlug: "apple",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/mobile-accessories/apple-airpower-wireless-charger/1.webp",
            altText: "Wireless charging pad",
            isPrimary: true,
            sortOrder: 0,
          },
        ],
        variants: [
          {
            name: "Classic Matte White",
            sku: "APL-AIRPWR-01",
            price: 8500,
            compareAtPrice: 9900,
            costPrice: 6100,
            attributes: { Color: "White" },
            isDefault: true,
            quantity: 3, // Deliberate low stock alert!
            lowStockThreshold: 5,
          },
        ],
      },
      {
        slug: "rolex-cellini-moonphase-edition",
        name: "Rolex Cellini Moonphase Edition",
        shortDescription: "Timeless dress timepiece featuring sapphire crystal and moonphase dial.",
        description:
          "Exquisite collector dress timepiece with sculpted rose-tone case, astronomical moonphase indicator, and genuine leather strap.",
        status: ProductStatus.ACTIVE,
        isFeatured: true,
        categorySlug: "luxury-watches",
        brandSlug: "rolex",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/mens-watches/rolex-cellini-moonphase/1.webp",
            altText: "Rolex Cellini Moonphase front dial",
            isPrimary: true,
            sortOrder: 0,
          },
          {
            url: "https://cdn.dummyjson.com/product-images/mens-watches/rolex-cellini-moonphase/2.webp",
            altText: "Rolex Cellini Moonphase side profile",
            isPrimary: false,
            sortOrder: 1,
          },
        ],
        variants: [
          {
            name: "39mm White Dial / Brown Strap",
            sku: "RLX-CMN-39W",
            price: 18500,
            compareAtPrice: 22000,
            costPrice: 12500,
            attributes: { Size: "39mm", Strap: "Alligator Brown" },
            isDefault: true,
            quantity: 19,
            lowStockThreshold: 4,
          },
        ],
      },
      {
        slug: "brown-leather-heritage-watch",
        name: "Brown Leather Heritage Watch",
        shortDescription: "Minimalist everyday dress watch with stitched Italian leather band.",
        description:
          "Clean cream dial paired with brushed stainless steel casing and water-resistant 5ATM everyday durability.",
        status: ProductStatus.ACTIVE,
        isFeatured: false,
        categorySlug: "luxury-watches",
        brandSlug: "rolex",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/mens-watches/brown-leather-belt-watch/1.webp",
            altText: "Brown Leather Watch",
            isPrimary: true,
            sortOrder: 0,
          },
          {
            url: "https://cdn.dummyjson.com/product-images/mens-watches/brown-leather-belt-watch/2.webp",
            altText: "Brown Leather Watch clasp detail",
            isPrimary: false,
            sortOrder: 1,
          },
        ],
        variants: [
          {
            name: "Espresso Brown",
            sku: "WTH-BRN-ESP",
            price: 4850,
            compareAtPrice: 5800,
            costPrice: 2900,
            attributes: { Strap: "Espresso Brown" },
            isDefault: true,
            quantity: 45,
            lowStockThreshold: 8,
          },
          {
            name: "Black Dial Edition",
            sku: "WTH-BRN-BLK",
            price: 5100,
            compareAtPrice: 6000,
            costPrice: 3100,
            attributes: { Strap: "Midnight Black" },
            isDefault: false,
            quantity: 30,
            lowStockThreshold: 6,
          },
        ],
      },
      {
        slug: "nike-air-jordan-1-red-black",
        name: "Nike Air Jordan 1 Retro Red & Black",
        shortDescription: "Classic Bred colorway high-top sneakers with Air-Sole cushioning.",
        description:
          "Full-grain leather upper, perforated toe box, encapsulated Air cushioning, and iconic Wings logo.",
        status: ProductStatus.ACTIVE,
        isFeatured: true,
        categorySlug: "sneakers-footwear",
        brandSlug: "nike",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/mens-shoes/nike-air-jordan-1-red-and-black/1.webp",
            altText: "Nike Air Jordan 1 side",
            isPrimary: true,
            sortOrder: 0,
          },
          {
            url: "https://cdn.dummyjson.com/product-images/mens-shoes/nike-air-jordan-1-red-and-black/2.webp",
            altText: "Nike Air Jordan 1 pair",
            isPrimary: false,
            sortOrder: 1,
          },
        ],
        variants: [
          {
            name: "EU 42 — Red / Black",
            sku: "NKE-AJ1-42",
            price: 14900,
            compareAtPrice: 17500,
            costPrice: 10200,
            attributes: { Size: "EU 42", Color: "Bred" },
            isDefault: true,
            quantity: 24,
            lowStockThreshold: 5,
          },
          {
            name: "EU 43 — Red / Black",
            sku: "NKE-AJ1-43",
            price: 14900,
            compareAtPrice: 17500,
            costPrice: 10200,
            attributes: { Size: "EU 43", Color: "Bred" },
            isDefault: false,
            quantity: 18,
            lowStockThreshold: 5,
          },
        ],
      },
      {
        slug: "puma-future-rider-trainers",
        name: "Puma Future Rider Trainers",
        shortDescription: "Retro-inspired lightweight street trainers with Federbein shock sole.",
        description:
          "Breathable nylon and suede overlays with ultra-light IMEVA midsole built for daily city wear.",
        status: ProductStatus.ACTIVE,
        isFeatured: false,
        categorySlug: "sneakers-footwear",
        brandSlug: "puma",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/mens-shoes/puma-future-rider-trainers/1.webp",
            altText: "Puma Future Rider",
            isPrimary: true,
            sortOrder: 0,
          },
          {
            url: "https://cdn.dummyjson.com/product-images/mens-shoes/puma-future-rider-trainers/2.webp",
            altText: "Puma Future Rider outsole",
            isPrimary: false,
            sortOrder: 1,
          },
        ],
        variants: [
          {
            name: "EU 41 — Cobalt Mix",
            sku: "PMA-FR-41",
            price: 9800,
            compareAtPrice: 11200,
            costPrice: 6700,
            attributes: { Size: "EU 41" },
            isDefault: true,
            quantity: 20,
            lowStockThreshold: 4,
          },
          {
            name: "EU 42 — Cobalt Mix",
            sku: "PMA-FR-42",
            price: 9800,
            compareAtPrice: 11200,
            costPrice: 6700,
            attributes: { Size: "EU 42" },
            isDefault: false,
            quantity: 0, // Deliberate out-of-stock variant alert!
            lowStockThreshold: 4,
          },
        ],
      },
      {
        slug: "classic-polarized-sunglasses",
        name: "Classic Polarized Sunglasses",
        shortDescription: "UV400 anti-glare polarized sunglasses with lightweight acetate frame.",
        description:
          "Full UVA/UVB protection for bright Dhaka commutes and weekend getaways, complete with hard travel case.",
        status: ProductStatus.ACTIVE,
        isFeatured: false,
        categorySlug: "sunglasses-fragrances",
        brandSlug: "chanel",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/sunglasses/black-sun-glasses/1.webp",
            altText: "Classic Black Polarized Sunglasses",
            isPrimary: true,
            sortOrder: 0,
          },
          {
            url: "https://cdn.dummyjson.com/product-images/sunglasses/classic-sun-glasses/1.webp",
            altText: "Classic Sunglasses side angle",
            isPrimary: false,
            sortOrder: 1,
          },
        ],
        variants: [
          {
            name: "Jet Black UV400",
            sku: "SUN-CLS-BLK",
            price: 2450,
            compareAtPrice: 3200,
            costPrice: 1200,
            attributes: { Color: "Jet Black" },
            isDefault: true,
            quantity: 54,
            lowStockThreshold: 10,
          },
          {
            name: "Forest Green Tint",
            sku: "SUN-CLS-GRN",
            price: 2650,
            compareAtPrice: 3400,
            costPrice: 1350,
            attributes: { Color: "Green" },
            isDefault: false,
            quantity: 26,
            lowStockThreshold: 8,
          },
        ],
      },
      {
        slug: "chanel-coco-noir-eau-de-parfum",
        name: "Chanel Coco Noir Eau De Parfum",
        shortDescription: "Magnetic luminous oriental fragrance with bergamot, rose, and patchouli notes.",
        description:
          "Draft product queued for upcoming winter fragrance drop review before storefront publication.",
        status: ProductStatus.DRAFT,
        isFeatured: false,
        categorySlug: "sunglasses-fragrances",
        brandSlug: "chanel",
        images: [
          {
            url: "https://cdn.dummyjson.com/product-images/fragrances/chanel-coco-noir-eau-de/1.webp",
            altText: "Chanel Coco Noir bottle",
            isPrimary: true,
            sortOrder: 0,
          },
        ],
        variants: [
          {
            name: "100ml EDP",
            sku: "CHN-CN-100",
            price: 13500,
            compareAtPrice: 15200,
            costPrice: 9800,
            attributes: { Volume: "100ml" },
            isDefault: true,
            quantity: 15,
            lowStockThreshold: 4,
          },
        ],
      },
    ];

    interface CreatedProductInfo {
      id: string;
      slug: string;
      variants: Array<{ id: string; sku: string; price: number }>;
    }
    const productsBySlug = new Map<string, CreatedProductInfo>();

    for (const p of productSeeds) {
      const existing = await prisma.product.findUnique({
        where: { slug: p.slug },
        include: { variants: { select: { id: true, sku: true, price: true } } },
      });

      if (existing) {
        productsBySlug.set(p.slug, {
          id: existing.id,
          slug: existing.slug,
          variants: existing.variants.map((v) => ({
            id: v.id,
            sku: v.sku,
            price: Number(v.price),
          })),
        });
      } else {
        const res = await api<{
          product: {
            id: string;
            slug: string;
            variants: Array<{ id: string; sku: string; price: string }>;
          };
        }>("POST", "/products", adminToken, {
          name: p.name,
          slug: p.slug,
          shortDescription: p.shortDescription,
          description: p.description,
          status: p.status,
          fulfillmentType: "IN_HOUSE",
          isFeatured: p.isFeatured,
          categoryId: categoryIds.get(p.categorySlug),
          brandId: brandIds.get(p.brandSlug),
          images: p.images,
          variants: p.variants.map((v) => ({
            name: v.name,
            sku: v.sku,
            price: v.price,
            compareAtPrice: v.compareAtPrice,
            costPrice: v.costPrice,
            attributes: v.attributes,
            isDefault: v.isDefault,
            isActive: true,
            inventory: {
              quantity: v.quantity,
              lowStockThreshold: v.lowStockThreshold,
              trackInventory: true,
              allowBackorder: false,
            },
          })),
        });

        productsBySlug.set(p.slug, {
          id: res.product.id,
          slug: res.product.slug,
          variants: res.product.variants.map((v) => ({
            id: v.id,
            sku: v.sku,
            price: Number(v.price),
          })),
        });
      }
    }

    // One inventory restock movement example if movements are empty
    const movementCount = await prisma.inventoryMovement.count();
    if (movementCount === 0) {
      const airpodsVar = productsBySlug.get("apple-airpods-wireless")!.variants[0];
      await api("POST", `/inventory/${airpodsVar.id}/adjust`, adminToken, {
        type: "RESTOCK",
        quantityDelta: 5,
        reason: "Dhaka central warehouse restock shipment #WH-204",
      });
    }
    console.log(`5/12 ${productsBySlug.size} Products + variants + stock movements ready`);

    // 6. Coupons
    const couponSeeds = [
      {
        code: "OZYIN10",
        description: "10% storewide seasonal privilege discount (up to ৳1,500)",
        discountType: "PERCENTAGE",
        discountValue: 10,
        maxDiscountAmount: 1500,
        minOrderAmount: 2000,
        usageLimit: 250,
        perUserLimit: 2,
        startsAt: daysAgo(15, 0).toISOString(),
        expiresAt: hoursFromNow(24 * 30).toISOString(),
        isActive: true,
      },
      {
        code: "FLAT500",
        description: "Flat ৳500 instant savings on orders above ৳4,000",
        discountType: "FIXED",
        discountValue: 500,
        minOrderAmount: 4000,
        usageLimit: 120,
        perUserLimit: 1,
        startsAt: daysAgo(10, 0).toISOString(),
        expiresAt: hoursFromNow(24 * 20).toISOString(),
        isActive: true,
      },
      {
        code: "COMEBACK15",
        description: "15% win-back coupon for Product View & Cart Recovery campaigns",
        discountType: "PERCENTAGE",
        discountValue: 15,
        maxDiscountAmount: 2000,
        minOrderAmount: 1500,
        usageLimit: 500,
        perUserLimit: 1,
        startsAt: daysAgo(5, 0).toISOString(),
        expiresAt: hoursFromNow(24 * 45).toISOString(),
        isActive: true,
      },
    ];

    for (const c of couponSeeds) {
      const existing = await prisma.coupon.findUnique({ where: { code: c.code } });
      if (!existing) {
        await api("POST", "/coupons", adminToken, c);
      }
    }
    console.log("6/12 Coupons ensured via POST /coupons");

    // 7. Offers
    const existingOfferCount = await prisma.offer.count();
    if (existingOfferCount === 0) {
      await api("POST", "/offers", adminToken, {
        title: "Welcome First-Order Perk",
        subtitle: "Enjoy 10% off + Free Delivery on your very first order at OZYIN",
        badgeText: "NEW CUSTOMER",
        popupTitle: "Welcome to OZYIN — Flat 10% Off + Free Delivery!",
        popupDescription:
          "Your first order automatically unlocks 10% off (up to ৳1,000) and zero delivery fees anywhere in Bangladesh.",
        popupImage:
          "https://cdn.dummyjson.com/product-images/smartphones/iphone-13-pro/1.webp",
        ctaText: "Shop Trending Gear",
        ctaUrl: "/products?sortBy=trending",
        showPopup: true,
        firstOrderOnly: true,
        autoApply: true,
        discountType: "PERCENTAGE",
        discountValue: 10,
        maxDiscountAmount: 1000,
        freeDelivery: true,
        minOrderAmount: 1000,
        priority: 10,
        isActive: true,
      });
      await api("POST", "/offers", adminToken, {
        title: "Winter Free Express Delivery",
        subtitle: "Automatic free shipping across BD on orders over ৳10,000",
        badgeText: "FREE SHIPPING",
        showPopup: false,
        firstOrderOnly: false,
        autoApply: true,
        discountType: "NONE",
        discountValue: 0,
        freeDelivery: true,
        minOrderAmount: 10000,
        priority: 5,
        isActive: true,
      });
    }
    console.log("7/12 Offers ensured via POST /offers");

    // 8. Bundles
    const macVar = productsBySlug.get("apple-macbook-pro-14-space-grey")!.variants[0];
    const airpodsMaxVar = productsBySlug.get("apple-airpods-max-silver")!.variants[0];
    const jordanVar = productsBySlug.get("nike-air-jordan-1-red-black")!.variants[0];
    const sunglassVar = productsBySlug.get("classic-polarized-sunglasses")!.variants[0];

    const bundleSeeds = [
      {
        name: "Apple Creator Studio Combo",
        slug: "apple-creator-studio-combo",
        description: "Bundle MacBook Pro 14\" Space Grey + AirPods Max Silver and save 12%.",
        badgeText: "SAVE 12%",
        discountType: "PERCENTAGE",
        discountValue: 12,
        isActive: true,
        priority: 10,
        items: [
          { variantId: macVar.id, quantity: 1 },
          { variantId: airpodsMaxVar.id, quantity: 1 },
        ],
      },
      {
        name: "Street Style Weekend Kit",
        slug: "street-style-weekend-kit",
        description: "Pair Nike Air Jordan 1 Retro with Classic Polarized Sunglasses for ৳1,500 off.",
        badgeText: "৳1,500 OFF",
        discountType: "FIXED_AMOUNT",
        discountValue: 1500,
        isActive: true,
        priority: 6,
        items: [
          { variantId: jordanVar.id, quantity: 1 },
          { variantId: sunglassVar.id, quantity: 1 },
        ],
      },
    ];
    for (const b of bundleSeeds) {
      const existing = await prisma.productBundle.findUnique({ where: { slug: b.slug } });
      if (!existing) {
        await api("POST", "/bundles", adminToken, b);
      }
    }
    console.log("8/12 Product Bundles ensured via POST /bundles");

    // 9. Flash Sales
    const airpodsVar = productsBySlug.get("apple-airpods-wireless")!.variants[0];
    const watchVar = productsBySlug.get("brown-leather-heritage-watch")!.variants[0];
    const iphoneVar = productsBySlug.get("apple-iphone-13-pro")!.variants[0];
    const rolexVar = productsBySlug.get("rolex-cellini-moonphase-edition")!.variants[0];
    const chargerVar = productsBySlug.get("apple-airpower-wireless-charger")!.variants[0];
    const zenbookVar = productsBySlug.get("asus-zenbook-pro-dual-screen")!.variants[0];
    const pumaVar = productsBySlug.get("puma-future-rider-trainers")!.variants[0];

    const flashSeeds = [
      {
        name: "Weekend Tech Flash Drop",
        slug: "weekend-tech-flash-drop",
        description: "Limited-stock weekend markdowns on customer favorites.",
        bannerText: "LIVE NOW — Up to 20% Off Tech & Heritage Essentials",
        startsAt: hoursAgo(4).toISOString(),
        endsAt: hoursFromNow(44).toISOString(),
        isActive: true,
        items: [
          { variantId: airpodsVar.id, salePrice: 16500, maxQtyPerOrder: 2, stockCap: 20 },
          { variantId: watchVar.id, salePrice: 3990, maxQtyPerOrder: 3, stockCap: 25 },
        ],
      },
      {
        name: "Midnight Sneaker & Shade Blitz",
        slug: "midnight-sneaker-blitz",
        description: "Scheduled flash event dropping tomorrow night.",
        bannerText: "STARTS SOON — Sneaker & Eyewear Flash Event",
        startsAt: hoursFromNow(24).toISOString(),
        endsAt: hoursFromNow(72).toISOString(),
        isActive: true,
        items: [
          { variantId: jordanVar.id, salePrice: 12900, maxQtyPerOrder: 2, stockCap: 10 },
          { variantId: sunglassVar.id, salePrice: 1950, maxQtyPerOrder: 4, stockCap: 30 },
        ],
      },
    ];
    for (const fs of flashSeeds) {
      const existing = await prisma.flashSale.findUnique({ where: { slug: fs.slug } });
      if (!existing) {
        await api("POST", "/flash-sales", adminToken, fs);
      }
    }
    console.log("9/12 Flash Sales ensured via POST /flash-sales");

    // 10. Orders & Payments (realistic multi-day timeline for Revenue / Net Profit / COGS / Selling Velocity)
    const existingOrdersCount = await prisma.order.count();
    const deliveredOrdersByCustomer = new Map<string, Set<string>>();

    if (existingOrdersCount === 0) {
      interface OrderSeedSpec {
        customerKey: string;
        daysAgo: number;
        paymentMethod: PaymentMethod;
        txRef?: string;
        targetStatus: OrderStatus;
        markPaidAtCreate?: boolean;
        verifyPaid?: boolean;
        restockOnReturn?: boolean;
        courierLossAmount?: number;
        utmSource: string;
        utmMedium: string;
        utmCampaign: string;
        items: Array<{ variantId: string; quantity: number }>;
        internalNote?: string;
      }

      const orderSpecs: OrderSeedSpec[] = [
        {
          customerKey: "tanvir",
          daysAgo: 21,
          paymentMethod: PaymentMethod.BKASH,
          txRef: "BKX9842101",
          targetStatus: OrderStatus.DELIVERED,
          markPaidAtCreate: true,
          utmSource: "facebook",
          utmMedium: "cpc",
          utmCampaign: "winter_tech_drop",
          items: [
            { variantId: macVar.id, quantity: 1 },
            { variantId: airpodsVar.id, quantity: 1 },
          ],
          internalNote: "VIP creator customer — verified phone call.",
        },
        {
          customerKey: "nusrat",
          daysAgo: 17,
          paymentMethod: PaymentMethod.NAGAD,
          txRef: "NGD7719202",
          targetStatus: OrderStatus.DELIVERED,
          markPaidAtCreate: true,
          utmSource: "instagram",
          utmMedium: "stories",
          utmCampaign: "iphone_showcase",
          items: [{ variantId: iphoneVar.id, quantity: 1 }],
        },
        {
          customerKey: "rafiq",
          daysAgo: 12,
          paymentMethod: PaymentMethod.COD,
          targetStatus: OrderStatus.DELIVERED,
          verifyPaid: true,
          utmSource: "google",
          utmMedium: "search",
          utmCampaign: "brand_bd",
          items: [
            { variantId: jordanVar.id, quantity: 2 },
            { variantId: sunglassVar.id, quantity: 1 },
          ],
        },
        {
          customerKey: "farhana",
          daysAgo: 9,
          paymentMethod: PaymentMethod.BKASH,
          txRef: "BKX5521004",
          targetStatus: OrderStatus.DELIVERED,
          markPaidAtCreate: true,
          utmSource: "facebook",
          utmMedium: "cpc",
          utmCampaign: "watch_collection",
          items: [
            { variantId: rolexVar.id, quantity: 1 },
            { variantId: watchVar.id, quantity: 2 },
          ],
        },
        {
          customerKey: "tanvir",
          daysAgo: 6,
          paymentMethod: PaymentMethod.BKASH,
          txRef: "BKX6632105",
          targetStatus: OrderStatus.DELIVERED,
          markPaidAtCreate: true,
          utmSource: "direct",
          utmMedium: "email",
          utmCampaign: "vip_retargeting",
          items: [{ variantId: airpodsMaxVar.id, quantity: 1 }],
        },
        {
          customerKey: "mehedi",
          daysAgo: 4,
          paymentMethod: PaymentMethod.COD,
          targetStatus: OrderStatus.DELIVERED,
          verifyPaid: true,
          utmSource: "facebook",
          utmMedium: "cpc",
          utmCampaign: "sneaker_drop",
          items: [
            { variantId: iphoneVar.id, quantity: 1 },
            { variantId: airpodsVar.id, quantity: 2 },
          ],
        },
        {
          customerKey: "sadia",
          daysAgo: 3,
          paymentMethod: PaymentMethod.NAGAD,
          txRef: "NGD9012307",
          targetStatus: OrderStatus.SHIPPED,
          markPaidAtCreate: true,
          utmSource: "instagram",
          utmMedium: "reels",
          utmCampaign: "lifestyle_kit",
          items: [
            { variantId: watchVar.id, quantity: 2 },
            { variantId: sunglassVar.id, quantity: 2 },
          ],
        },
        {
          customerKey: "nusrat",
          daysAgo: 2,
          paymentMethod: PaymentMethod.COD,
          targetStatus: OrderStatus.SHIPPED,
          utmSource: "google",
          utmMedium: "organic",
          utmCampaign: "seo",
          items: [{ variantId: pumaVar.id, quantity: 1 }],
        },
        {
          customerKey: "farhana",
          daysAgo: 1,
          paymentMethod: PaymentMethod.BKASH,
          txRef: "BKX3301999",
          targetStatus: OrderStatus.PACKED,
          markPaidAtCreate: true,
          utmSource: "facebook",
          utmMedium: "cpc",
          utmCampaign: "creator_laptops",
          items: [{ variantId: zenbookVar.id, quantity: 1 }],
        },
        {
          customerKey: "rafiq",
          daysAgo: 1,
          paymentMethod: PaymentMethod.NAGAD,
          txRef: "NGD8844112",
          targetStatus: OrderStatus.PENDING,
          utmSource: "instagram",
          utmMedium: "cpc",
          utmCampaign: "winter_tech_drop",
          items: [{ variantId: airpodsMaxVar.id, quantity: 1 }],
          internalNote: "Awaiting Nagad trx verification on Payments screen.",
        },
        {
          customerKey: "mehedi",
          daysAgo: 0,
          paymentMethod: PaymentMethod.BKASH,
          txRef: "BKX7741290",
          targetStatus: OrderStatus.PENDING,
          utmSource: "direct",
          utmMedium: "none",
          utmCampaign: "direct",
          items: [
            { variantId: chargerVar.id, quantity: 1 },
            { variantId: sunglassVar.id, quantity: 1 },
          ],
        },
        {
          customerKey: "sadia",
          daysAgo: 8,
          paymentMethod: PaymentMethod.COD,
          targetStatus: OrderStatus.RETURNED,
          restockOnReturn: true,
          courierLossAmount: 150,
          utmSource: "facebook",
          utmMedium: "cpc",
          utmCampaign: "sneaker_drop",
          items: [{ variantId: jordanVar.id, quantity: 1 }],
          internalNote: "Customer requested size exchange; courier return fee logged.",
        },
        {
          customerKey: "mehedi",
          daysAgo: 14,
          paymentMethod: PaymentMethod.COD,
          targetStatus: OrderStatus.CANCELLED,
          utmSource: "direct",
          utmMedium: "none",
          utmCampaign: "direct",
          items: [{ variantId: watchVar.id, quantity: 1 }],
          internalNote: "Cancelled before dispatch by customer request.",
        },
      ];

      for (const spec of orderSpecs) {
        const cust = customersByKey.get(spec.customerKey)!;
        const created = await api<{
          order: { id: string; payment?: { id: string } };
        }>("POST", "/orders/admin", adminToken, {
          customerName: cust.name,
          customerEmail: cust.email,
          customerPhone: cust.phone,
          deliveryZone: cust.deliveryZone,
          shippingAddress: {
            division: cust.division,
            district: cust.district,
            area: cust.area,
            street: cust.street,
            postalCode: cust.postalCode,
          },
          paymentMethod: spec.paymentMethod,
          markAsPaid: Boolean(spec.markPaidAtCreate),
          customerTransactionRef: spec.txRef,
          initialStatus:
            spec.targetStatus === OrderStatus.PENDING
              ? OrderStatus.PENDING
              : OrderStatus.CONFIRMED,
          internalNote: spec.internalNote,
          items: spec.items,
        });

        const orderId = created.order.id;

        if (spec.verifyPaid && created.order.payment?.id) {
          await api("PATCH", `/payments/${created.order.payment.id}/verify`, adminToken, {
            status: PaymentStatus.PAID,
            gatewayTransactionId: spec.txRef ?? `COD-${orderId.slice(0, 8).toUpperCase()}`,
            verificationNote: "Cash collected and settled via Steadfast courier.",
          });
        }

        const transitionSteps: Record<OrderStatus, OrderStatus[]> = {
          PENDING: [],
          CONFIRMED: [],
          PROCESSING: [OrderStatus.PROCESSING],
          PACKED: [OrderStatus.PACKED],
          SHIPPED: [OrderStatus.PACKED, OrderStatus.SHIPPED],
          DELIVERED: [OrderStatus.PACKED, OrderStatus.SHIPPED, OrderStatus.DELIVERED],
          RETURN_REQUESTED: [
            OrderStatus.PACKED,
            OrderStatus.SHIPPED,
            OrderStatus.DELIVERED,
            OrderStatus.RETURN_REQUESTED,
          ],
          RETURNED: [
            OrderStatus.PACKED,
            OrderStatus.SHIPPED,
            OrderStatus.DELIVERED,
            OrderStatus.RETURNED,
          ],
          CANCELLED: [OrderStatus.CANCELLED],
          REFUNDED: [
            OrderStatus.PACKED,
            OrderStatus.SHIPPED,
            OrderStatus.DELIVERED,
            OrderStatus.RETURNED,
            OrderStatus.REFUNDED,
          ],
        };

        for (const nextStatus of transitionSteps[spec.targetStatus]) {
          await api("PATCH", `/orders/admin/${orderId}/status`, adminToken, {
            status: nextStatus,
            note: `Order transitioned to ${nextStatus}`,
            ...(nextStatus === OrderStatus.RETURNED
              ? {
                  restockOnReturn: spec.restockOnReturn ?? true,
                  courierLossAmount: spec.courierLossAmount ?? 0,
                }
              : {}),
          });
        }

        // Backdate timestamps & attach UTM metadata for realistic multi-day analytics & attribution
        const backdate = daysAgo(spec.daysAgo, 14);
        await prisma.order.update({
          where: { id: orderId },
          data: {
            createdAt: backdate,
            updatedAt: backdate,
            utmSource: spec.utmSource,
            utmMedium: spec.utmMedium,
            utmCampaign: spec.utmCampaign,
          },
        });
        await prisma.orderItem.updateMany({
          where: { orderId },
          data: { createdAt: backdate },
        });
        await prisma.payment.updateMany({
          where: { orderId },
          data: {
            createdAt: backdate,
            ...(spec.markPaidAtCreate || spec.verifyPaid
              ? { verifiedAt: backdate }
              : {}),
          },
        });

        if (spec.targetStatus === OrderStatus.DELIVERED) {
          const fullOrder = await prisma.order.findUnique({
            where: { id: orderId },
            include: { items: { include: { variant: { select: { productId: true } } } } },
          });
          if (fullOrder) {
            const set =
              deliveredOrdersByCustomer.get(spec.customerKey) ?? new Set<string>();
            for (const it of fullOrder.items) {
              if (it.variant?.productId) set.add(it.variant.productId);
            }
            deliveredOrdersByCustomer.set(spec.customerKey, set);
          }
        }
      }
      console.log(`10/12 ${orderSpecs.length} Orders + Payments created & backdated`);
    } else {
      console.log(`10/12 Skipping orders (${existingOrdersCount} already present)`);
    }

    // 11. Verified Product Reviews
    const reviewCount = await prisma.productReview.count();
    if (reviewCount === 0) {
      const reviewSeeds = [
        {
          customerKey: "tanvir",
          productSlug: "apple-macbook-pro-14-space-grey",
          rating: 5,
          title: "Incredible battery and crisp XDR screen",
          comment:
            "Delivered inside Banani within 24 hours in factory-sealed box. Best investment for video work.",
          approve: true,
          reply: "Thank you Tanvir! Thrilled the MacBook Pro arrived fast and sealed.",
        },
        {
          customerKey: "nusrat",
          productSlug: "apple-iphone-13-pro",
          rating: 5,
          title: "120Hz display feels effortless",
          comment:
            "Authentic Sierra Blue unit, Nagad verification took less than 15 minutes. Highly recommended!",
          approve: true,
          reply: "Thanks Nusrat! Enjoy your new iPhone 13 Pro.",
        },
        {
          customerKey: "rafiq",
          productSlug: "nike-air-jordan-1-red-black",
          rating: 5,
          title: "Clean stitching & fast Chattogram delivery",
          comment:
            "Box came well bubble-wrapped to Nasirabad and sizing EU 42 fits true to size.",
          approve: true,
          reply: null,
        },
        {
          customerKey: "farhana",
          productSlug: "rolex-cellini-moonphase-edition",
          rating: 4,
          title: "Classy leather finish",
          comment:
            "Dial looks sharp under warm lighting. Would love an extra clasp option, otherwise 10/10.",
          approve: true,
          reply: "Appreciate the feedback Farhana — more strap styles coming soon!",
        },
        {
          customerKey: "mehedi",
          productSlug: "apple-airpods-wireless",
          rating: 5,
          title: "Crystal clear calls and instant pairing",
          comment:
            "Got these on Flash Drop to Sylhet. Battery lasts easily through my work week.",
          approve: false, // Pending moderation on /admin/reviews!
          reply: null,
        },
      ];

      for (const r of reviewSeeds) {
        const cust = customersByKey.get(r.customerKey)!;
        const prod = productsBySlug.get(r.productSlug)!;
        const created = await api<{ review: { id: string } }>(
          "POST",
          "/reviews",
          cust.token,
          {
            productId: prod.id,
            rating: r.rating,
            title: r.title,
            comment: r.comment,
          },
        );
        if (r.approve || r.reply) {
          await api("PATCH", `/reviews/admin/${created.review.id}`, adminToken, {
            status: r.approve ? "APPROVED" : "PENDING",
            ...(r.reply ? { adminReply: r.reply } : {}),
          });
        }
      }
      console.log("11/12 Verified Product Reviews seeded via POST /reviews");
    }

    // 12. Business Expenses, Risk Blacklist, Product Views, & Abandoned Carts
    const demoExpenseExists = await prisma.expense.count({
      where: { title: "Meta Facebook & Instagram Winter Ad Spend" },
    });
    if (demoExpenseExists === 0) {
      const expenseSeeds = [
        {
          title: "Meta Facebook & Instagram Winter Ad Spend",
          category: ExpenseCategory.MARKETING,
          amount: 18500,
          incurredAt: daysAgo(15, 10).toISOString(),
          note: "Conversion campaign — Tech & Sneakers",
        },
        {
          title: "Google Search Brand Keywords",
          category: ExpenseCategory.MARKETING,
          amount: 7200,
          incurredAt: daysAgo(7, 10).toISOString(),
          note: "High-intent electronics search ads",
        },
        {
          title: "Premium Rigid Mailer Boxes & Bubble Wrap",
          category: ExpenseCategory.PACKAGING,
          amount: 4600,
          incurredAt: daysAgo(12, 16).toISOString(),
          note: "500 custom branded boxes batch",
        },
        {
          title: "Dhaka Warehouse Rent — Monthly",
          category: ExpenseCategory.RENT,
          amount: 22000,
          incurredAt: daysAgo(20, 9).toISOString(),
          note: "Banani fulfillment hub lease",
        },
        {
          title: "Moderator & Dispatch Operations Payroll",
          category: ExpenseCategory.SALARY,
          amount: 28000,
          incurredAt: daysAgo(5, 17).toISOString(),
          note: "Staff monthly compensation",
        },
        {
          title: "Fiber Internet, Electricity & Warehouse Utilities",
          category: ExpenseCategory.UTILITIES,
          amount: 3900,
          incurredAt: daysAgo(3, 12).toISOString(),
          note: "Monthly operational utility bills",
        },
      ];

      for (const ex of expenseSeeds) {
        await api("POST", "/expenses", adminToken, ex);
      }
    }

    const blockedCount = await prisma.blockedPhone.count();
    if (blockedCount === 0) {
      await api("POST", "/risk/blocked-phones", adminToken, {
        phone: "01700998877",
        mode: "BLOCKED",
        reason: "Repeated fake COD orders with unreachable phone & Tor exit attempts.",
      });
      await api("POST", "/risk/blocked-phones", adminToken, {
        phone: "01900554433",
        mode: "ADVANCE_ONLY",
        reason: "Two consecutive courier returns; require bKash/Nagad delivery advance.",
      });
    }

    // Authenticated Product Views (hot NOT_PURCHASED leads + repeat views)
    const viewCount = await prisma.productView.count();
    if (viewCount === 0) {
      const viewSessions: Array<{
        customerKey: string;
        productSlug: string;
        variantId?: string;
        source: string;
        repeat: number;
      }> = [
        // Hot leads who viewed multiple times and did NOT purchase that product yet:
        { customerKey: "sadia", productSlug: "apple-iphone-13-pro", variantId: iphoneVar.id, source: "flash-sale-banner", repeat: 4 },
        { customerKey: "farhana", productSlug: "apple-airpods-max-silver", variantId: airpodsMaxVar.id, source: "home-trending", repeat: 3 },
        { customerKey: "rafiq", productSlug: "apple-macbook-pro-14-space-grey", variantId: macVar.id, source: "search", repeat: 3 },
        { customerKey: "nusrat", productSlug: "rolex-cellini-moonphase-edition", variantId: rolexVar.id, source: "recommendations", repeat: 2 },
        { customerKey: "mehedi", productSlug: "nike-air-jordan-1-red-black", variantId: jordanVar.id, source: "category", repeat: 3 },
        { customerKey: "tanvir", productSlug: "asus-zenbook-pro-dual-screen", variantId: zenbookVar.id, source: "home-featured", repeat: 2 },
        { customerKey: "sadia", productSlug: "apple-airpods-wireless", variantId: airpodsVar.id, source: "flash-sale", repeat: 2 },
        // Plus purchased views:
        { customerKey: "tanvir", productSlug: "apple-macbook-pro-14-space-grey", variantId: macVar.id, source: "search", repeat: 2 },
        { customerKey: "nusrat", productSlug: "apple-iphone-13-pro", variantId: iphoneVar.id, source: "instagram", repeat: 2 },
      ];

      for (const vs of viewSessions) {
        const cust = customersByKey.get(vs.customerKey)!;
        for (let i = 0; i < vs.repeat; i++) {
          await api("POST", `/products/${vs.productSlug}/view`, cust.token, {
            variantId: vs.variantId,
            source: vs.source,
          });
        }
      }

      // Mark 1 lead as already sent SMS+Email retargeting earlier for dashboard history
      const tanvir = customersByKey.get("tanvir")!;
      const zenbook = productsBySlug.get("asus-zenbook-pro-dual-screen")!;
      await prisma.productView.updateMany({
        where: { userId: tanvir.id, productId: zenbook.id },
        data: {
          lastMarketingSentAt: daysAgo(1, 16),
          lastMarketingChannel: "BOTH",
          lastMarketingCouponCode: "COMEBACK15",
        },
      });
    }

    // Abandoned Carts & Expired Checkout Sessions (idle > 30 mins so /admin/abandoned-carts renders immediately)
    const sadia = customersByKey.get("sadia")!;
    const farhana = customersByKey.get("farhana")!;

    const existingSadiaCart = await prisma.cart.findUnique({ where: { userId: sadia.id } });
    if (!existingSadiaCart) {
      await api("POST", "/cart/items", sadia.token, {
        variantId: iphoneVar.id,
        quantity: 1,
      });
      await prisma.cart.update({
        where: { userId: sadia.id },
        data: { updatedAt: hoursAgo(8) },
      });
    }

    const existingAbandonedSessions = await prisma.checkoutSession.count({
      where: {
        userId: { in: [sadia.id, farhana.id] },
        completedAt: null,
      },
    });
    if (existingAbandonedSessions === 0) {
      await prisma.checkoutSession.create({
        data: {
          userId: farhana.id,
          status: CheckoutStatus.EXPIRED,
          customerName: farhana.name,
          customerEmail: farhana.email,
          customerPhone: farhana.phone,
          deliveryZone: farhana.deliveryZone,
          shippingAddress: {
            division: farhana.division,
            district: farhana.district,
            area: farhana.area,
            street: farhana.street,
            postalCode: farhana.postalCode,
          },
          itemsSnapshot: [
            {
              variantId: airpodsMaxVar.id,
              productName: "Apple AirPods Max Silver",
              variantName: "Silver Aluminum",
              sku: "APL-APM-SLV",
              unitPrice: "64500.00",
              quantity: 1,
              lineTotal: "64500.00",
            },
          ],
          paymentMethod: PaymentMethod.BKASH,
          subtotalAmount: "64500.00",
          deliveryCharge: "0.00",
          discountAmount: "0.00",
          totalAmount: "64500.00",
          expiresAt: hoursAgo(12),
          createdAt: hoursAgo(14),
          updatedAt: hoursAgo(14),
        },
      });
    }

    console.log("12/12 Expenses, Risk Rules, Product Views, and Abandoned Carts seeded!");

    const summary = {
      categories: await prisma.category.count(),
      brands: await prisma.brand.count(),
      products: await prisma.product.count(),
      orders: await prisma.order.count(),
      coupons: await prisma.coupon.count(),
      offers: await prisma.offer.count(),
      bundles: await prisma.productBundle.count(),
      flashSales: await prisma.flashSale.count(),
      reviews: await prisma.productReview.count(),
      productViews: await prisma.productView.count(),
      expenses: await prisma.expense.count(),
      blockedPhones: await prisma.blockedPhone.count(),
    };
    console.log("\n=== DATABASE SUMMARY ===");
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  }
}

void run().catch((err) => {
  console.error("Demo seed failed:", err);
  process.exitCode = 1;
});
