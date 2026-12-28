import { createSerwistRoute } from "@serwist/turbopack";
import { publicRoute } from "@/lib/authz";

/**
 * Step 54: serves the service worker (/serwist/sw.js) built from src/sw/sw.ts.
 * Built once at deploy (force-static). The precache is the built JS and CSS,
 * the fonts and the brand images; public/pdf-checks is left out (test PDFs).
 */
const revision = process.env.VERCEL_GIT_COMMIT_SHA || crypto.randomUUID();

const route = createSerwistRoute({
  swSrc: "src/sw/sw.ts",
  useNativeEsbuild: true,
  globPatterns: [".next/static/**/*.{js,css,woff,woff2,ico,png,svg,webp}", "public/brand/*.{png,svg,ico}", "public/fonts/*.woff2"],
  additionalPrecacheEntries: [{ url: "/offline", revision }],
  esbuildOptions: { tsconfig: "src/sw/tsconfig.json" },
});

export const { dynamic, dynamicParams, revalidate, generateStaticParams } = route;

export async function GET(...args: Parameters<typeof route.GET>) {
  publicRoute("the service worker script: code only, no data");
  return route.GET(...args);
}
