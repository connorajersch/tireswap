// This file never runs in the browser, so fast refresh does not apply.
/* eslint-disable react-refresh/only-export-components */
/**
 * Build-time only: renders the homepage, business, city and province pages to HTML so search
 * engines (and anyone waiting on JavaScript) get real content. scripts/postbuild.mjs
 * bundles this for Node and writes the files. The homepage is the whole app, which React hydrates in the
 * browser. The other pages are simplified, and the app replaces their markup.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import App from "./App";
import { toSearchLocation } from "./api/staticClient";
import type { IndexEntry, OptimalDatesResponse } from "./api/types";
import AppFooter from "./components/AppFooter";
import BusinessInfo from "./components/BusinessInfo";
import ProvinceCities from "./components/ProvinceCities";
import WhyTheseDates from "./components/WhyTheseDates";
import {
  BUSINESS_TITLE,
  HOME_TITLE,
  SITE_ORIGIN,
  cityPath,
  nearbyCities,
  provinceCities,
  swapHeading,
} from "./lib/cityPages";
import { EMBEDDED_CITY_ID, type EmbeddedCity } from "./lib/embeddedCity";
import { cityOf, placeFromLocation, provinceOf } from "./lib/place";

type Page = {
  /** Router path with a trailing slash, e.g. "/on/windsor/". */
  path: string;
  title: string;
  description: string;
  body: ReactNode;
  /** Set when `body` is exactly what the app renders, so main.tsx can hydrate it. */
  hydrate?: boolean;
  /** Set on city pages. */
  city?: EmbeddedCity;
};

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

const pageUrl = (path: string): string => `${SITE_ORIGIN}${BASE}${path}`;

const Shell = ({ className, children }: { className: string; children: ReactNode }) => (
  <div className={`app ${className} is-first-load`}>
    <div className="stage" />
    <header className="app-header">
      <a className="brand" href={`${BASE}/`}>
        TireSwap
      </a>
    </header>
    <main>{children}</main>
    <AppFooter />
  </div>
);

/** Shown when a page is shared. The file is in public/, 1200 x 630. */
const SHARE_IMAGE = {
  path: "/social-preview.png",
  alt: "TireSwap: When do you swap your tires? A tire between a snowy blue half and an orange half.",
};

const homePage: Page = {
  path: "/",
  title: HOME_TITLE,
  description:
    "When to swap your winter and summer tires, worked out from the weather stations around your town in Canada.",
  hydrate: true,
  body: <App />,
};

const businessPage: Page = {
  path: "/business/",
  title: BUSINESS_TITLE,
  description:
    "Put your tire shop next to your city's tire swap dates on TireSwap. One sponsor per city, with a report of views and clicks.",
  body: (
    <Shell className="page-landing page-business">
      <BusinessInfo />
    </Shell>
  ),
};

const cityPage = (
  entries: IndexEntry[],
  entry: IndexEntry,
  path: string,
  data: OptimalDatesResponse,
): Page => {
  const place = placeFromLocation(toSearchLocation(entry));
  const nearby = nearbyCities(entries, entry);
  const summer = data.switch_to_summer;
  const winter = data.switch_to_winter;
  const heading = swapHeading(place.label);
  return {
    path,
    title: `${heading} | TireSwap`,
    description: `In ${place.label}, put summer tires on around ${summer} and winter tires on around ${winter}. Based on six years of temperatures from ${data.stations.returned} nearby weather stations.`,
    city: { place, nearby, data },
    body: (
      <Shell className="page-swap">
        <section className="hero swap">
          <h1 className="place">{heading}</h1>
          <div className="date-cards">
            <div className="date-card date-card-winter">
              <span>Winters on</span>
              <strong>{winter}</strong>
            </div>
            <div className="date-card date-card-summer">
              <span>Summers on</span>
              <strong>{summer}</strong>
            </div>
          </div>
        </section>
        <WhyTheseDates
          city={cityOf(place)}
          province={provinceOf(place)}
          data={data}
          nearby={nearby}
        />
      </Shell>
    ),
  };
};

/** Every page to write. Throws when two cities would share an address. */
export const buildPages = (
  entries: IndexEntry[],
  readResult: (id: string) => OptimalDatesResponse,
): Page[] => {
  const pages: Page[] = [homePage, businessPage];
  const seen = new Map<string, string>();
  const provinces = new Set<string>();

  for (const entry of entries) {
    const path = cityPath(entry);
    if (!path) {
      continue;
    }
    const other = seen.get(path);
    if (other) {
      throw new Error(`${entry.id} and ${other} both map to ${path}`);
    }
    seen.set(path, entry.id);
    provinces.add(entry.province);
    pages.push(cityPage(entries, entry, path, readResult(entry.id)));
  }

  for (const code of provinces) {
    const province = provinceCities(entries, code);
    const path = province?.provinces.find(({ name }) => name === province.name)?.path;
    if (!province || !path) {
      continue;
    }
    pages.push({
      path,
      title: `${swapHeading(province.name)} | TireSwap`,
      description: `Summer and winter tire swap dates for ${province.cities.length === 1 ? province.cities[0]?.name : `${province.cities.length} cities`} in ${province.name}, based on temperatures from nearby weather stations.`,
      body: (
        <Shell className="page-landing page-province">
          <ProvinceCities province={province} />
        </Shell>
      ),
    });
  }
  return pages;
};

/** What social sites and chat apps read to preview a link. */
const ShareTags = ({ title, description }: Pick<Page, "title" | "description">) => (
  <>
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="TireSwap" />
    <meta property="og:title" content={title} />
    <meta property="og:description" content={description} />
    <meta property="og:image" content={pageUrl(SHARE_IMAGE.path)} />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content={SHARE_IMAGE.alt} />
    <meta name="twitter:card" content="summary_large_image" />
  </>
);

const Head = ({ page }: { page: Page }) => (
  <>
    <link rel="canonical" href={pageUrl(page.path)} />
    <meta property="og:url" content={pageUrl(page.path)} />
    <ShareTags title={page.title} description={page.description} />
  </>
);

/** Swap one piece of the built index.html, failing loudly if the template changed. */
const replaceOnce = (html: string, pattern: RegExp, replacement: string): string => {
  if (!pattern.test(html)) {
    throw new Error(`index.html no longer matches ${pattern}`);
  }
  return html.replace(pattern, () => replacement);
};

/** Fill the built index.html with one page. */
export const renderPage = (template: string, page: Page): string => {
  // Hydration needs the extra markers that renderToString adds.
  const render = page.hydrate ? renderToString : renderToStaticMarkup;
  const body = render(
    <StaticRouter basename={BASE || "/"} location={`${BASE}${page.path}`}>
      {page.body}
    </StaticRouter>,
  )
    // The CSP blocks style attributes in HTML. React sets these again in the browser.
    .replace(/ style="[^"]*"/g, "");
  // "<" is escaped so no value can close the script element. The type is not
  // executable, so the script-src policy does not apply to it.
  const data = page.city
    ? `<script type="application/json" id="${EMBEDDED_CITY_ID}">${JSON.stringify(page.city).replace(/</g, "\\u003c")}</script>`
    : "";

  let html = replaceOnce(
    template,
    /<title>[^<]*<\/title>/,
    renderToStaticMarkup(<title>{page.title}</title>),
  );
  html = replaceOnce(
    html,
    /<meta\s+name="description"[^>]*>/,
    renderToStaticMarkup(<meta name="description" content={page.description} />),
  );
  html = replaceOnce(
    html,
    /<\/head>/,
    `${renderToStaticMarkup(<Head page={page} />)}</head>`,
  );
  return replaceOnce(
    html,
    /<div id="root"><\/div>/,
    `<div id="root"${page.hydrate ? " data-hydrate" : ""}>${body}</div>${data}`,
  );
};

/**
 * Add the share tags to the empty page behind the app routes (/results, /explore and
 * so on). It has no canonical link or og:url, because it stands in for many addresses.
 */
export const renderAppPage = (template: string): string =>
  replaceOnce(
    template,
    /<\/head>/,
    `${renderToStaticMarkup(<ShareTags title={HOME_TITLE} description={homePage.description} />)}</head>`,
  );

export const renderSitemap = (pages: Page[]): string => {
  const urls = pages
    .map((page) => `  <url><loc>${pageUrl(page.path)}</loc></url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
};
