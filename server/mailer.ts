import nodemailer from "nodemailer";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Header values must never contain CR/LF, even if a display name or title did. */
function safeHeader(raw: string): string {
  return raw.replace(/[\r\n\x00]+/g, " ").trim().slice(0, 200);
}

function parseSmtpPort(raw: string | undefined): number {
  const parsed = parseInt((raw || "587").trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 65535) {
    return 587;
  }
  return parsed;
}

export function isSmtpConfigured(): boolean {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  return Boolean(host && user && pass);
}

/** Shared SMTP settings, so every message uses identical timeouts and sender. */
function mailTransport(brand: string): {
  transporter: ReturnType<typeof nodemailer.createTransport>;
  from: string;
} {
  const host = process.env.SMTP_HOST!.trim();
  const port = parseSmtpPort(process.env.SMTP_PORT);
  const user = process.env.SMTP_USER!.trim();
  const pass = process.env.SMTP_PASS!.trim();
  const rawFrom = process.env.SMTP_FROM?.trim();
  const secure = process.env.SMTP_SECURE === "true" || port === 465;

  // Avoid SMTP 553 sender-mismatch rejections on Gmail/Yandex/Mail.ru if
  // SMTP_FROM is left as a placeholder.
  const from =
    rawFrom && !rawFrom.includes("@example.com") ? rawFrom : `"${brand}" <${user}>`;

  return {
    transporter: nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    }),
    from,
  };
}

export async function sendResetEmail(
  toEmail: string,
  username: string,
  code: string,
  lang: "ru" | "en" = "ru"
): Promise<boolean> {
  if (!isSmtpConfigured()) {
    return false;
  }

  const defaultBrand = lang === "en" ? "Workspace" : "Рабочее пространство";
  const { transporter, from } = mailTransport(defaultBrand);

  const safeUsername = escapeHtml(username);
  const isEn = lang === "en";

  const subject = isEn
    ? "Password reset code — Workspace"
    : "Код восстановления пароля — Рабочее пространство";

  const text = isEn
    ? `Hello, ${username}!\n\nYour 6-digit password reset code is: ${code}\nThis code is valid for 15 minutes.\n\nIf you did not request a password reset, you can safely ignore this email.`
    : `Здравствуйте, ${username}!\n\nВаш 6-значный код для восстановления пароля: ${code}\nКод действителен в течение 15 минут.\n\nЕсли вы не запрашивали сброс пароля, просто проигнорируйте это письмо.`;

  const html = isEn
    ? `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; padding: 24px; background-color: #f4f4f5; color: #18181b;">
        <div style="max-width: 480px; margin: 0 auto; background: #ffffff; border: 2px solid #18181b; padding: 28px;">
          <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 800; color: #18181b;">Password reset</h2>
          <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.5;">Hello, <strong>${safeUsername}</strong>!</p>
          <p style="margin: 0 0 20px 0; font-size: 14px; line-height: 1.5;">Use this 6-digit verification code to set a new password in Workspace:</p>
          <div style="background-color: #18181b; color: #ffffff; padding: 16px; text-align: center; font-family: monospace; font-size: 28px; font-weight: 700; letter-spacing: 6px; margin: 20px 0;">
            ${code}
          </div>
          <p style="margin: 16px 0 0 0; font-size: 12px; color: #71717a; line-height: 1.5;">This code expires in 15 minutes. If you did not request a password reset, please ignore this email.</p>
        </div>
      </div>
    `
    : `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; padding: 24px; background-color: #f4f4f5; color: #18181b;">
        <div style="max-width: 480px; margin: 0 auto; background: #ffffff; border: 2px solid #18181b; padding: 28px;">
          <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 800; color: #18181b;">Восстановление пароля</h2>
          <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.5;">Здравствуйте, <strong>${safeUsername}</strong>!</p>
          <p style="margin: 0 0 20px 0; font-size: 14px; line-height: 1.5;">Используйте этот 6-значный код для установки нового пароля в приложении «Рабочее пространство»:</p>
          <div style="background-color: #18181b; color: #ffffff; padding: 16px; text-align: center; font-family: monospace; font-size: 28px; font-weight: 700; letter-spacing: 6px; margin: 20px 0;">
            ${code}
          </div>
          <p style="margin: 16px 0 0 0; font-size: 12px; color: #71717a; line-height: 1.5;">Код действителен в течение 15 минут. Если вы не запрашивали смену пароля, проигнорируйте это сообщение.</p>
        </div>
      </div>
    `;

  try {
    await transporter.sendMail({
      from,
      to: safeHeader(toEmail),
      subject,
      text,
      html,
    });
    console.log("[SMTP] Код восстановления отправлен.");
    return true;
  } catch (err) {
    console.error("[SMTP ERROR] Не удалось отправить письмо через SMTP:", err);
    return false;
  } finally {
    transporter.close();
  }
}

export async function sendEventReminderEmail(
  toEmail: string,
  username: string,
  classroomName: string,
  eventTitle: string,
  startsAt: string,
  minutesBefore: number
): Promise<boolean> {
  if (!isSmtpConfigured()) return false;

  const { transporter, from } = mailTransport("Рабочее пространство");

  const when = new Date(startsAt);
  const whenLabel = Number.isNaN(when.getTime())
    ? startsAt
    : `${when.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const safeTitle = escapeHtml(eventTitle);
  const safeClassroom = escapeHtml(classroomName);
  const safeUsername = escapeHtml(username);

  try {
    await transporter.sendMail({
      from,
      to: safeHeader(toEmail),
      subject: safeHeader(`Напоминание: ${eventTitle} — ${classroomName}`),
      text: `Здравствуйте, ${username}!\n\nНапоминаем: «${eventTitle}» в группе «${classroomName}» начнётся ${whenLabel} (через ${minutesBefore} мин.).\n\nInteractive Calendar`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; padding: 24px; background-color: #f4f4f5; color: #18181b;">
          <div style="max-width: 480px; margin: 0 auto; background: #ffffff; border: 2px solid #18181b; padding: 28px;">
            <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 800;">Напоминание о событии</h2>
            <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.5;">Здравствуйте, <strong>${safeUsername}</strong>!</p>
            <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.5;">Событие <strong>«${safeTitle}»</strong> в группе <strong>«${safeClassroom}»</strong> начнётся <strong>${escapeHtml(whenLabel)}</strong> — через ${minutesBefore} мин.</p>
            <p style="margin: 16px 0 0 0; font-size: 12px; color: #71717a;">Interactive Calendar</p>
          </div>
        </div>
      `,
    });
    return true;
  } catch (err) {
    console.error("[SMTP ERROR] Не удалось отправить напоминание:", err);
    return false;
  } finally {
    transporter.close();
  }
}

export async function sendBirthdayEmail(
  toEmail: string,
  recipientName: string,
  birthdayName: string,
  classroomName: string
): Promise<boolean> {
  if (!isSmtpConfigured()) return false;

  const { transporter, from } = mailTransport("Рабочее пространство");

  const safeRecipient = escapeHtml(recipientName);
  const safeBirthday = escapeHtml(birthdayName);
  const safeClassroom = escapeHtml(classroomName);

  try {
    await transporter.sendMail({
      from,
      to: safeHeader(toEmail),
      subject: safeHeader(`🎂 Скоро день рождения: ${birthdayName}`),
      text: `Здравствуйте, ${recipientName}!\n\nЧерез неделю день рождения у ${birthdayName}${classroomName ? ` — группа «${classroomName}»` : ""}. Самое время подготовить поздравление!\n\nInteractive Calendar`,
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; padding: 24px; background-color: #f4f4f5; color: #18181b;">
          <div style="max-width: 480px; margin: 0 auto; background: #ffffff; border: 2px solid #18181b; padding: 28px;">
            <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 800;">🎂 Скоро день рождения</h2>
            <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.5;">Здравствуйте, <strong>${safeRecipient}</strong>!</p>
            <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.5;">Через неделю день рождения у <strong>${safeBirthday}</strong>${safeClassroom ? ` — группа <strong>«${safeClassroom}»</strong>` : ""}. Самое время подготовить поздравление!</p>
            <p style="margin: 16px 0 0 0; font-size: 12px; color: #71717a;">Interactive Calendar</p>
          </div>
        </div>
      `,
    });
    return true;
  } catch (err) {
    console.error("[SMTP ERROR] Не удалось отправить поздравление:", err);
    return false;
  } finally {
    transporter.close();
  }
}

/**
 * Confirmation of a (new) email address: a 6-digit code for typing into the app
 * and a one-click link for a phone or another browser. Both are single-use and
 * point at the same pending request.
 */
export async function sendEmailVerificationEmail(
  toEmail: string,
  username: string,
  code: string,
  link: string,
  lang: "ru" | "en" = "ru",
  ttlHours = 24
): Promise<boolean> {
  if (!isSmtpConfigured()) return false;

  const defaultBrand = lang === "en" ? "Workspace" : "Рабочее пространство";
  const { transporter, from } = mailTransport(defaultBrand);

  const safeUsername = escapeHtml(username);
  const safeLink = escapeHtml(link);
  const isEn = lang === "en";

  const subject = isEn
    ? "Confirm your email — Workspace"
    : "Подтверждение почты — Рабочее пространство";

  const text = isEn
    ? `Hello, ${username}!\n\nConfirm this address for your Workspace account.\n\nCode: ${code}\nOr open the link: ${link}\n\nThe code and the link are valid for ${ttlHours} hours and work once. If you did not add this address, ignore this email: nothing changes.`
    : `Здравствуйте, ${username}!\n\nПодтвердите этот адрес для аккаунта в приложении «Рабочее пространство».\n\nКод: ${code}\nИли откройте ссылку: ${link}\n\nКод и ссылка действуют ${ttlHours} ч. и срабатывают один раз. Если вы не добавляли этот адрес, просто проигнорируйте письмо — ничего не изменится.`;

  const html = isEn
    ? `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; padding: 24px; background-color: #f4f4f5; color: #18181b;">
        <div style="max-width: 480px; margin: 0 auto; background: #ffffff; border: 2px solid #18181b; padding: 28px;">
          <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 800; color: #18181b;">Confirm your email</h2>
          <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.5;">Hello, <strong>${safeUsername}</strong>!</p>
          <p style="margin: 0 0 20px 0; font-size: 14px; line-height: 1.5;">Confirm <strong>${escapeHtml(toEmail)}</strong> to use it for password recovery and reminders in Workspace.</p>
          <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.5;">Your 6-digit code:</p>
          <div style="background-color: #18181b; color: #ffffff; padding: 16px; text-align: center; font-family: monospace; font-size: 28px; font-weight: 700; letter-spacing: 6px; margin: 16px 0;">${code}</div>
          <p style="margin: 20px 0; text-align: center;">
            <a href="${safeLink}" style="display: inline-block; background-color: #18181b; color: #ffffff; text-decoration: none; font-weight: 700; font-size: 14px; padding: 12px 22px;">Confirm with one click</a>
          </p>
          <p style="margin: 16px 0 0 0; font-size: 12px; color: #71717a; line-height: 1.5;">The code and the link work once and expire in ${ttlHours} hours. If you did not add this address, ignore this email.</p>
        </div>
      </div>
    `
    : `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; padding: 24px; background-color: #f4f4f5; color: #18181b;">
        <div style="max-width: 480px; margin: 0 auto; background: #ffffff; border: 2px solid #18181b; padding: 28px;">
          <h2 style="margin: 0 0 16px 0; font-size: 20px; font-weight: 800; color: #18181b;">Подтверждение почты</h2>
          <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.5;">Здравствуйте, <strong>${safeUsername}</strong>!</p>
          <p style="margin: 0 0 20px 0; font-size: 14px; line-height: 1.5;">Подтвердите адрес <strong>${escapeHtml(toEmail)}</strong>, чтобы использовать его для восстановления пароля и напоминаний.</p>
          <p style="margin: 0 0 12px 0; font-size: 14px; line-height: 1.5;">Ваш 6-значный код:</p>
          <div style="background-color: #18181b; color: #ffffff; padding: 16px; text-align: center; font-family: monospace; font-size: 28px; font-weight: 700; letter-spacing: 6px; margin: 16px 0;">${code}</div>
          <p style="margin: 20px 0; text-align: center;">
            <a href="${safeLink}" style="display: inline-block; background-color: #18181b; color: #ffffff; text-decoration: none; font-weight: 700; font-size: 14px; padding: 12px 22px;">Подтвердить одним нажатием</a>
          </p>
          <p style="margin: 16px 0 0 0; font-size: 12px; color: #71717a; line-height: 1.5;">Код и ссылка действуют один раз и истекают через ${ttlHours} ч. Если вы не добавляли этот адрес, проигнорируйте письмо.</p>
        </div>
      </div>
    `;

  try {
    await transporter.sendMail({ from, to: safeHeader(toEmail), subject, text, html });
    console.log("[SMTP] Письмо для подтверждения адреса отправлено.");
    return true;
  } catch (err) {
    console.error("[SMTP ERROR] Не удалось отправить письмо подтверждения:", err);
    return false;
  } finally {
    transporter.close();
  }
}
