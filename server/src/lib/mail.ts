import nodemailer from 'nodemailer';
import { config, mailConfigured } from '../config.js';
import { HttpError } from './http.js';

export interface Mail {
  fromName: string;
  replyTo?: string;
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

/** Messages clairs pour les causes courantes ; le détail technique reste dans les journaux du serveur. */
function explain(code: string | undefined) {
  if (code === 'EAUTH') return 'Le serveur d’envoi refuse l’identifiant ou le mot de passe (SMTP_USER, SMTP_PASS)';
  if (code === 'EENVELOPE') return 'Le serveur d’envoi refuse l’adresse du destinataire ou de l’expéditeur';
  if (code && ['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ETLS'].includes(code)) return 'Serveur d’envoi injoignable (SMTP_HOST, SMTP_PORT)';
  return 'L’email n’a pas pu être envoyé';
}

export async function sendMail(m: Mail) {
  if (!mailConfigured()) throw new HttpError(503, 'L’envoi d’emails n’est pas configuré');
  const { host, port, user, pass, from } = config.smtp;
  const secure = port === 465;
  const transport = nodemailer.createTransport({
    host,
    port,
    secure,
    // Le mot de passe ne part jamais en clair : chiffrement exigé dès qu'il y a un identifiant
    requireTLS: !secure && !!user,
    ...(user ? { auth: { user, pass } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    await transport.sendMail({
      from: { name: m.fromName, address: from },
      replyTo: m.replyTo,
      to: m.to,
      cc: m.cc?.length ? m.cc : undefined,
      subject: m.subject,
      text: m.text,
      attachments: m.attachments,
    });
  } catch (e) {
    const err = e as { code?: string; message?: string };
    console.error(`Envoi d'email impossible : ${err.code ?? ''} ${err.message ?? ''}`);
    throw new HttpError(502, explain(err.code));
  } finally {
    transport.close();
  }
}

/* Limite d'envoi par utilisateur : protège la réputation de l'adresse d'expédition */
const WINDOW = 60 * 60 * 1000;
const LIMIT = 60;
const sent = new Map<string, number[]>();
export function mailRateLimit(userId: string) {
  const now = Date.now();
  const list = (sent.get(userId) ?? []).filter((t) => now - t < WINDOW);
  if (list.length >= LIMIT) throw new HttpError(429, 'Limite atteinte : 60 emails par heure. Réessayez plus tard.');
  sent.set(userId, [...list, now]);
}
