import { describe, expect, it } from "vitest";
import type { IndexEntry, OptimalDatesResponse } from "./api/types";
import { buildPages, renderAppPage, renderPage, renderSitemap } from "./prerender";

const TEMPLATE = `<html><head>
  <meta
    name="description"
    content="Default"
  />
  <title>TireSwap</title>
</head><body><div id="root"></div></body></html>`;

const windsor: IndexEntry = {
  id: "c-1",
  city: "Windsor",
  province: "ON",
  postal_code: null,
  lat: 42.3,
  lon: -83.02,
  population: 229_660,
  summer_day: 114,
  winter_day: 315,
};

const result: OptimalDatesResponse = {
  latitude: 42.3,
  longitude: -83.02,
  switch_to_summer: "April 24",
  switch_to_winter: "November 11",
  stations_analyzed: 1,
  stations: {
    requested: 5,
    returned: 1,
    list: [{ id: 1, name: "</script><b>WINDSOR A", distance_km: 5.7 }],
    distance_km: { min: 5.7, avg: 5.7, max: 5.7 },
  },
  quality: {
    summer: { stations_with_data: 1, coverage_pct: 100 },
    winter: { stations_with_data: 1, coverage_pct: 100 },
    data_years: { min_span_years: 6, avg_span_years: 6, max_span_years: 6 },
    outliers: [],
  },
  years: [{ year: 2025, switch_to_summer: "April 18", switch_to_winter: null }],
};

describe("prerendered pages", () => {
  const pages = buildPages([windsor], () => result);
  const [home, business, city] = pages;
  const html = renderPage(TEMPLATE, city!);

  it("writes the homepage, a city page and its province page", () => {
    expect(pages.map((page) => page.path)).toEqual([
      "/",
      "/business/",
      "/on/windsor/",
      "/on/",
    ]);
  });

  it("puts the headline, search box and city links in the homepage HTML", () => {
    const homeHtml = renderPage(TEMPLATE, home!);
    expect(homeHtml).toContain(
      "<title>When to Change Your Winter Tires in Canada | TireSwap</title>",
    );
    expect(homeHtml).toContain('<link rel="canonical" href="https://tireswap.app/"/>');
    expect(homeHtml).toContain("<h1>When do you swap your tires?</h1>");
    expect(homeHtml).toContain('role="search"');
    expect(homeHtml).toContain('href="/on/toronto/"');
    // Without this the headline starts invisible and fades in twice.
    expect(homeHtml).toContain('class="app page-landing is-first-load"');
    // React takes over this markup in the browser instead of replacing it.
    expect(homeHtml).toContain('<div id="root" data-hydrate>');
    expect(html).toContain('<div id="root"><');
    expect(homeHtml).not.toContain('id="city-data"');
    expect(homeHtml).not.toContain("style=");
  });

  it("puts the business page's own title and text in its HTML", () => {
    const businessHtml = renderPage(TEMPLATE, business!);
    expect(businessHtml).toContain("<title>Sponsor Your City | TireSwap</title>");
    expect(businessHtml).toContain(
      '<link rel="canonical" href="https://tireswap.app/business/"/>',
    );
    expect(businessHtml).toContain("<h1>Sponsor your city</h1>");
    expect(businessHtml).toContain("mailto:business@tireswap.app");
    expect(businessHtml).not.toContain("style=");
  });

  it("puts the city, its dates and its address in the HTML", () => {
    expect(html).toContain("<title>When to swap winter tires in Windsor, ON | TireSwap");
    expect(html).toContain(
      '<link rel="canonical" href="https://tireswap.app/on/windsor/"/>',
    );
    expect(html).toContain("<strong>April 24</strong>");
    expect(html).toContain("April 18");
    expect(html).not.toContain('content="Default"');
    // The site's CSP would block these.
    expect(html).not.toContain("style=");
  });

  it("gives every page a share image", () => {
    for (const head of [
      ...pages.map((page) => renderPage(TEMPLATE, page)),
      renderAppPage(TEMPLATE),
    ]) {
      expect(head).toContain(
        '<meta property="og:image" content="https://tireswap.app/social-preview.png"/>',
      );
      expect(head).toContain('<meta name="twitter:card" content="summary_large_image"/>');
    }
  });

  it("does not pass the app page off as the homepage", () => {
    const app = renderAppPage(TEMPLATE);
    expect(app).not.toContain('rel="canonical"');
    expect(app).not.toContain("og:url");
    expect(app).toContain('<div id="root"></div>');
  });

  it("does not let data close the embedded script element", () => {
    expect(html).not.toContain("</script><b>");
    const json = /id="city-data">(.*?)<\/script>/.exec(html)?.[1] ?? "";
    const { data } = JSON.parse(json) as { data: OptimalDatesResponse };
    expect(data.stations.list[0]?.name).toBe("</script><b>WINDSOR A");
  });

  it("refuses two cities with the same address", () => {
    expect(() => buildPages([windsor, { ...windsor, id: "c-2" }], () => result)).toThrow(
      "/on/windsor/",
    );
  });

  it("lists every page in the sitemap", () => {
    expect(renderSitemap(pages).match(/<loc>[^<]*/g)).toEqual([
      "<loc>https://tireswap.app/",
      "<loc>https://tireswap.app/business/",
      "<loc>https://tireswap.app/on/windsor/",
      "<loc>https://tireswap.app/on/",
    ]);
  });
});
