import { NestFactory } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.enableCors({ origin: true, credentials: true });
  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));

  const port = process.env.PORT || 3001;
  await app.listen(port, '0.0.0.0');
  console.log(`API running on http://localhost:${port}`);
}

// Top-level await is unavailable here: apps/api compiles to CommonJS (module:commonjs),
// where TLA is a TS1378 compile error. Keep bootstrap().catch() so startup failures are
// logged and the process exits non-zero. NOSONAR documents why TLA is intentionally not used.
bootstrap().catch((error) => { // NOSONAR: top-level await requires ESM (module:commonjs); .catch keeps startup errors visible
  console.error('Failed to start API:', error);
  process.exit(1);
});
