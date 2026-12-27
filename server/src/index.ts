import { config } from './config.js';
import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import morgan from 'morgan';
import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { errorHandler } from './lib/http.js';
import { requireAuth, requireCrud, requirePerm } from './middleware/auth.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import companyRoutes from './routes/companies.js';
import contactRoutes from './routes/contacts.js';
import dealRoutes from './routes/deals.js';
import activityRoutes from './routes/activities.js';
import documentRoutes from './routes/documents.js';
import settingsRoutes from './routes/settings.js';
import dashboardRoutes from './routes/dashboard.js';
import searchRoutes from './routes/search.js';
import productRoutes from './routes/products.js';
import collectionRoutes from './routes/collections.js';
import counterRoutes from './routes/counters.js';
import roleRoutes from './routes/roles.js';
import agentRoutes from './routes/agent.js';
import reportRoutes from './routes/reports.js';
import customFieldRoutes from './routes/customFields.js';
import attachmentRoutes from './routes/attachments.js';
import auditRoutes from './routes/audit.js';
import publicRoutes from './routes/public.js';
import recurringRoutes from './routes/recurring.js';
import automationRoutes from './routes/automations.js';
import notificationRoutes from './routes/notifications.js';
import calendarRoutes from './routes/calendar.js';
import duplicateRoutes from './routes/duplicates.js';
import { startScheduler } from './lib/automations.js';
import { exportRouter, importRouter } from './routes/csv.js';

const app = express();
// Sans proxy déclaré, X-Forwarded-For est ignoré : sinon chacun choisirait l'adresse vue par les limites d'essais
app.set('trust proxy', config.trustProxy);

const clientDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
const indexHtml = config.isProd && fs.existsSync(clientDist) ? fs.readFileSync(path.join(clientDist, 'index.html'), 'utf8') : '';
/** Scripts écrits dans index.html (thème) : autorisés par leur empreinte, tout autre script en ligne est bloqué. */
const inlineScripts = [...indexHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", ...inlineScripts],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    // Laissé à la plateforme : en local, le CRM est servi en http
    strictTransportSecurity: config.trustProxy > 0,
  }),
);

/** PostgreSQL refuse l'octet nul et les moitiés d'emoji dans un texte : la demande est rejetée (400) avant tout traitement. */
const badText = (s: string) => s.includes('\0') || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
const reviver = (key: string, value: unknown) => {
  if (badText(key) || (typeof value === 'string' && badText(value))) throw new SyntaxError('caractère interdit');
  return value;
};
app.use((req, res, next) => {
  if (/%00/.test(req.originalUrl)) res.status(400).json({ error: 'Demande invalide' });
  else next();
});
app.use('/api/import', express.json({ limit: '10mb', reviver })); // imports CSV volumineux
app.use(express.json({ limit: '1mb', reviver }));
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});
app.use(cookieParser());
if (!config.isProd) app.use(morgan('dev'));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.use('/api/auth', authRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/calendar', calendarRoutes); // l'agenda partagé se lit sans session, le reste l'exige
app.use('/api/users', requireAuth, userRoutes);
app.use('/api/companies', requireAuth, requireCrud('companies'), companyRoutes);
app.use('/api/contacts', requireAuth, requireCrud('contacts'), contactRoutes);
app.use('/api/deals', requireAuth, requireCrud('deals'), dealRoutes);
app.use('/api/activities', requireAuth, requireCrud('activities'), activityRoutes);
app.use('/api/documents', requireAuth, documentRoutes);
app.use('/api/settings', requireAuth, settingsRoutes);
app.use('/api/dashboard', requireAuth, dashboardRoutes);
app.use('/api/search', requireAuth, searchRoutes);
app.use('/api/products', requireAuth, productRoutes);
app.use('/api/collections', requireAuth, requirePerm('invoices.view'), collectionRoutes);
app.use('/api/counters', requireAuth, counterRoutes);
app.use('/api/export', requireAuth, requirePerm('data.export'), exportRouter);
app.use('/api/import', requireAuth, requirePerm('data.import'), importRouter);
app.use('/api/roles', requireAuth, roleRoutes);
app.use('/api/agent', requireAuth, agentRoutes);
app.use('/api/reports', requireAuth, reportRoutes);
app.use('/api/custom-fields', requireAuth, customFieldRoutes);
app.use('/api/attachments', requireAuth, attachmentRoutes);
app.use('/api/audit', requireAuth, auditRoutes);
app.use('/api/recurring', requireAuth, recurringRoutes);
app.use('/api/automations', requireAuth, requirePerm('admin.automations'), automationRoutes);
app.use('/api/notifications', requireAuth, notificationRoutes);
app.use('/api/duplicates', requireAuth, duplicateRoutes);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Route inconnue' });
});

// En production, l'API sert aussi le frontend compilé (client/dist)
if (indexHtml) {
  app.use(express.static(clientDist));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

app.use(errorHandler);

app.listen(config.port, () => {
  if (process.env.AUTOMATIONS !== 'off') startScheduler();
  console.log(`API CRM démarrée sur http://localhost:${config.port}`);
});
