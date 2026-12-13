"use client";

import { useState } from "react";
import { EMAIL, useFieldErrors, value } from "@/components/forms/useFieldErrors";
import { useModal } from "@/components/Modal";
import { INDUSTRIES, SIZES } from "@/lib/contact";

// Every field is required; the email must look like one.
const RULES = {
  company: (form: HTMLFormElement) =>
    value(form, "company").trim() ? "" : "Enter your company name.",
  industry: (form: HTMLFormElement) => (value(form, "industry") ? "" : "Select your industry."),
  size: (form: HTMLFormElement) => (value(form, "size") ? "" : "Select your company size."),
  email: (form: HTMLFormElement) => {
    const v = value(form, "email").trim();
    if (!v) return "Enter your email address.";
    return EMAIL.test(v) ? "" : "Enter an email address like name@company.com.";
  },
};
type FieldName = keyof typeof RULES;

const FAILED = {
  busy: "We are getting a lot of requests right now. Please try again in an hour or write to info@linwerk.com.",
  other: "Your request was not sent. Please try again or write to info@linwerk.com.",
};

/**
 * Request engineers. A valid form goes to /api/request (saved for the admin panel and emailed to the team); once it
 * is accepted the form empties itself and gives way to the "Request sent" dialog.
 */
export function RequestForm() {
  const { open, opens } = useModal();
  // each send starts a new epoch, so the emptied form shows no errors
  const { errors, field, recheck, validate } = useFieldErrors(RULES, opens);
  const box = (name: FieldName) => (errors[name] ? "rq-f is-bad" : "rq-f");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState("");

  return (
    <form
      className="rq-form"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const first = validate(form);
        if (first) {
          (form.elements.namedItem(first) as HTMLElement).focus();
          return;
        }
        if (sending) return;
        setSending(true);
        setFailed("");
        try {
          const res = await fetch("/api/request", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(Object.fromEntries(new FormData(form))),
          });
          if (!res.ok) throw new Error(String(res.status));
          form.reset();
          open();
        } catch (err) {
          setFailed(err instanceof Error && err.message === "429" ? FAILED.busy : FAILED.other);
        } finally {
          setSending(false);
        }
      }}
    >
      <label className={box("company")}>
        Company
        <input
          autoComplete="organization"
          placeholder="Enter your company name"
          required
          {...field("company")}
          onInput={recheck("company")}
        />
        <span className="rq-msg" id="m-company">
          {errors.company}
        </span>
      </label>{" "}
      <label className={box("industry")}>
        Industry
        <select required defaultValue="" {...field("industry")} onChange={recheck("industry")}>
          <option value="" disabled>
            Select your industry
          </option>
          {INDUSTRIES.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <span className="rq-msg" id="m-industry">
          {errors.industry}
        </span>
      </label>{" "}
      <label className={box("size")}>
        Company size
        <select required defaultValue="" {...field("size")} onChange={recheck("size")}>
          <option value="" disabled>
            Select your company size
          </option>
          {SIZES.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <span className="rq-msg" id="m-size">
          {errors.size}
        </span>
      </label>{" "}
      <label className={box("email")}>
        Email
        <input
          type="email"
          autoComplete="email"
          placeholder="Enter your work email"
          required
          {...field("email")}
          onInput={recheck("email")}
        />
        <span className="rq-msg" id="m-email">
          {errors.email}
        </span>
      </label>{" "}
      {/* a trap for bots: people neither see nor reach it */}
      <input
        type="text"
        name="website"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        hidden
      />
      <p className="rq-fail" role="alert">
        {failed}
      </p>
      <button type="submit" className="btn btn-primary" disabled={sending}>
        {sending ? "Sending…" : "Submit"}
      </button>
    </form>
  );
}
