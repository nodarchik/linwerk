"use client";

import { useState } from "react";
import { FormFoot } from "@/components/forms/FormFoot";
import { EMAIL, useFieldErrors, value } from "@/components/forms/useFieldErrors";
import { useModal } from "@/components/Modal";
import { SENIORITY, START } from "@/lib/contact";

// The rest is optional: these four are what matching a person starts from.
const RULES = {
  name: (form: HTMLFormElement) => (value(form, "name").trim() ? "" : "Enter your name."),
  role: (form: HTMLFormElement) =>
    value(form, "role").trim() ? "" : "Tell us the role or stack you need.",
  count: (form: HTMLFormElement) =>
    /^[1-9]\d{0,2}$/.test(value(form, "count").trim()) ? "" : "Enter a number from 1 to 999.",
  email: (form: HTMLFormElement) => {
    const v = value(form, "email").trim();
    if (!v) return "Enter your email address.";
    return EMAIL.test(v) ? "" : "Enter an email address like name@company.com.";
  },
};
type FieldName = keyof typeof RULES;

const FAILED = {
  busy: "You have sent several messages already. Please try again in an hour or write to info@linwerk.com.",
  robot:
    "We could not check that you are a person. Wait a moment and try again, or write to info@linwerk.com.",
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
  const [tries, setTries] = useState(0);

  return (
    <form
      className="rq-form"
      action="/api/request"
      method="post"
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
          setTries((n) => n + 1);
          open();
        } catch (err) {
          const status = err instanceof Error ? err.message : "";
          setFailed(
            status === "429" ? FAILED.busy : status === "403" ? FAILED.robot : FAILED.other,
          );
          setTries((n) => n + 1);
        } finally {
          setSending(false);
        }
      }}
    >
      <label className={box("name")}>
        Name
        <input
          autoComplete="name"
          placeholder="Enter your name"
          required
          {...field("name")}
          onInput={recheck("name")}
        />
        <span className="rq-msg" id="m-name">
          {errors.name}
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
      <label className={box("role")}>
        Role or stack
        <input
          placeholder="For example: senior backend engineer, Go"
          maxLength={300}
          required
          {...field("role")}
          onInput={recheck("role")}
        />
        <span className="rq-msg" id="m-role">
          {errors.role}
        </span>
      </label>{" "}
      <label className={box("count")}>
        How many engineers
        <input
          type="number"
          min={1}
          max={999}
          defaultValue={1}
          required
          {...field("count")}
          onInput={recheck("count")}
        />
        <span className="rq-msg" id="m-count">
          {errors.count}
        </span>
      </label>{" "}
      <label className="rq-f">
        Seniority (optional)
        <select name="seniority" defaultValue="">
          <option value="">Not sure yet</option>
          {SENIORITY.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </label>{" "}
      <label className="rq-f">
        Start (optional)
        <select name="start" defaultValue="">
          <option value="">Not sure yet</option>
          {START.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </label>{" "}
      <label className="rq-f">
        Company (optional)
        <input name="company" autoComplete="organization" placeholder="Enter your company name" />
      </label>{" "}
      <label className="rq-f">
        Anything else (optional)
        <textarea
          name="note"
          rows={3}
          maxLength={5_000}
          placeholder="The product, the team, the time zone you work in"
        />
      </label>{" "}
      <FormFoot tries={tries} />
      <p className="rq-fail" role="alert">
        {failed}
      </p>
      <button type="submit" className="btn btn-primary" disabled={sending}>
        {sending ? "Sending…" : "Request engineers"}
      </button>
    </form>
  );
}
