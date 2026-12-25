/** schema.org markup. "<" is escaped so the JSON can never close the script element. */
export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{
        __html: JSON.stringify({ "@context": "https://schema.org", ...data }).replace(
          /</g,
          "\\u003c",
        ),
      }}
    />
  );
}

/** The path to a page, from the home page down. */
export function BreadcrumbLd({ trail }: { trail: { name: string; path: string }[] }) {
  return (
    <JsonLd
      data={{
        "@type": "BreadcrumbList",
        itemListElement: [{ name: "Home", path: "/" }, ...trail].map(({ name, path }, i) => ({
          "@type": "ListItem",
          position: i + 1,
          name,
          item: `https://linwerk.com${path}`,
        })),
      }}
    />
  );
}
