/**
 * The catch-all for unknown addresses stands outside (panel) with the same frame: under the loading.tsx there, the
 * answer has begun streaming with status 200 before notFound() is reached, and here it can still say 404.
 */
export { default } from "../(panel)/layout";
