// Tailwind is used by the admin panel only (src/app/(admin)/admin.css). The marketing site's stylesheets hold no
// Tailwind at-rules, so the plugin passes them through unchanged.
const config = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};

export default config;
