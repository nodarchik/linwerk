/* Run as a process of its own by admin-texts.test.ts: the tests run with React's build for server components, which
   draws nothing. It reads the name of a part of the panel and its props, and prints the part as a browser gets it. */

import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GuardNotes } from "@/components/admin/guard-notes";
import { Brief } from "@/components/admin/outreach/brief";
import { CountryRules } from "@/components/admin/settings/country-rules";

const parts: Record<string, unknown> = { Brief, CountryRules, GuardNotes };
const [name, given] = process.argv.slice(2);
const props = JSON.parse(given, (key, value) => (key === "created_at" ? new Date(value) : value));
process.stdout.write(renderToStaticMarkup(createElement(parts[name] as ComponentType, props)));
