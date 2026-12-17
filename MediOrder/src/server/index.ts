import { Hono } from 'hono';
import { loadUser, sameOrigin } from './auth';
import { Fail, type Env, type Vars } from './util';
import accountRoutes from './routes/account';
import catalogRoutes, { recountExpired } from './routes/catalog';
import orderRoutes from './routes/orders';
import moneyRoutes from './routes/money';
import adminRoutes from './routes/admin';
import reportRoutes from './routes/reports';

const app = new Hono<{ Bindings: Env; Variables: Vars }>();

app.use('/api/*', async (c, next) => {
  await next();
  c.header('Cache-Control', c.res.headers.get('Cache-Control') ?? 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
});
app.use('/api/*', sameOrigin);
app.use('/api/*', loadUser);

accountRoutes(app);
catalogRoutes(app);
orderRoutes(app);
moneyRoutes(app);
adminRoutes(app);
reportRoutes(app);

// Lets the Android app open without a browser address bar (Trusted Web Activity).
app.get('/.well-known/assetlinks.json', (c) => c.body(c.env.ASSET_LINKS || '[]', 200, { 'Content-Type': 'application/json' }));

app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

app.onError((e, c) => {
  if (e instanceof Fail) return c.json({ error: e.message }, e.status as 400);
  console.log('error', c.req.method, c.req.path, String(e), (e as Error).stack);
  return c.json({ error: 'Something went wrong. Try again.' }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(recountExpired(env));
  },
} satisfies ExportedHandler<Env>;
