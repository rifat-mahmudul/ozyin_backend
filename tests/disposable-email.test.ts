import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DISPOSABLE_EMAIL_ERROR_MESSAGE,
  getDisposableDomainCount,
  isDisposableEmail,
} from "../src/utils/disposable-email.js";
import { registerSchema } from "../src/modules/auth/auth.validation.js";
import { initiateCheckoutSchema } from "../src/modules/checkout/checkout.validation.js";

describe("Disposable / Temp Email Detection", () => {
  it("loads a comprehensive local blocklist of disposable domains", () => {
    assert.ok(
      getDisposableDomainCount() > 100000,
      `Expected > 100,000 disposable domains, got ${getDisposableDomainCount()}`,
    );
  });

  it("blocks well-known disposable email providers", () => {
    const blocked = [
      "user@10minutemail.com",
      "user@10minutemail.net",
      "user@tempmail.plus",
      "user@temp-mail.org",
      "user@temp-mail.io",
      "user@mailinator.com",
      "user@yopmail.com",
      "user@guerrillamail.com",
      "user@sharklasers.com",
      "user@trashmail.com",
      "user@getnada.com",
      "user@mohmal.com",
      "user@emailondeck.com",
      "user@maildrop.cc",
      "user@fakeinbox.com",
      "user@burnermail.io",
      "user@mailsac.com",
      "user@tempail.com",
      "user@emailfake.com",
      "user@example.com",
      "user@example.org",
      "user@example.net",
      "user@fontgene.org",
      "user@mytemp.email",
      "user@obcma.com",
      "user@test.com",
      "user@fake.invalid",
      "user@site.localhost",
    ];

    for (const email of blocked) {
      assert.equal(isDisposableEmail(email), true, `Expected blocked: ${email}`);
    }
  });

  it("blocks subdomain, uppercase, whitespace, and trailing-dot bypasses", () => {
    const bypassAttempts = [
      "abc@sub.mailinator.com",
      "abc@foo.bar.yopmail.com",
      "  User@MAILINATOR.COM  ",
      "abc@10minutemail.com.",
      "abc@box.guerrillamail.com",
    ];

    for (const email of bypassAttempts) {
      assert.equal(
        isDisposableEmail(email),
        true,
        `Expected bypass blocked: ${email}`,
      );
    }
  });

  it("allows legitimate permanent email providers and custom domains", () => {
    const allowed = [
      "rifat@gmail.com",
      "shopper@yahoo.com",
      "buyer@outlook.com",
      "buyer@hotmail.com",
      "buyer@icloud.com",
      "buyer@proton.me",
      "support@ozyin.com",
      "tester@test.ozyin.local",
    ];

    for (const email of allowed) {
      assert.equal(isDisposableEmail(email), false, `Expected allowed: ${email}`);
    }
  });

  it("rejects disposable emails in registerSchema with a clear message", () => {
    const result = registerSchema.safeParse({
      body: {
        name: "Test User",
        email: "spammer@mailinator.com",
        phone: "01712345678",
        password: "Password123!",
      },
    });

    assert.equal(result.success, false);
    if (!result.success) {
      const messages = result.error.issues.map((issue) => issue.message);
      assert.ok(messages.includes(DISPOSABLE_EMAIL_ERROR_MESSAGE));
    }

    const valid = registerSchema.safeParse({
      body: {
        name: "Real User",
        email: "real.user@gmail.com",
        phone: "01712345678",
        password: "Password123!",
      },
    });
    assert.equal(valid.success, true);
  });

  it("rejects disposable emails in guest checkout validation", () => {
    const result = initiateCheckoutSchema.safeParse({
      body: {
        customer: {
          name: "Guest User",
          email: "guest@10minutemail.com",
          phone: "01712345678",
        },
        deliveryZone: "INSIDE_DHAKA",
        paymentMethod: "COD",
      },
    });

    assert.equal(result.success, false);
    if (!result.success) {
      const messages = result.error.issues.map((issue) => issue.message);
      assert.ok(messages.includes(DISPOSABLE_EMAIL_ERROR_MESSAGE));
    }
  });
});
