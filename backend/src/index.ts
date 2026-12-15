import express, { Express } from 'express';
import { createServer, Server as HttpServer } from 'http';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import { env } from './config/environment';
import { logger } from './config/logger';
import { webSocketService } from './services/websocket/websocket.service';
import { errorHandler, notFoundHandler } from './api/middleware/error-handler.middleware';
import { adminRateLimiter } from './api/middleware/rate-limit.middleware';
import { isAllowedCorsOrigin, parseTrustProxy } from './config/http-security';
import { closeDatabaseConnection } from './db';
import authRoutes from './api/routes/auth.routes';
import webauthnRoutes from './api/routes/webauthn.routes';
import setupRoutes from './api/routes/setup.routes';
import whatsappRoutes from './api/routes/whatsapp.routes';
import servicesRoutes from './api/routes/services.routes';
import requestsRoutes from './api/routes/requests.routes';
import settingsRoutes from './api/routes/settings.routes';
import systemRoutes from './api/routes/system.routes';
import contactsRoutes from './api/routes/contacts.routes';
import adminNotificationRoutes from './api/routes/admin-notification.routes';
import broadcastRoutes from './api/routes/broadcast.routes';
import { whatsappClientService } from './services/whatsapp/whatsapp-client.service';
import { qrCodeEmitterService } from './services/whatsapp/qr-code-emitter.service';
import { whatsappSessionService } from './services/whatsapp/whatsapp-session.service';
import { messageHandlerService } from './services/whatsapp/message-handler.service';
import { mediaMonitoringService } from './services/media-monitoring/media-monitoring.service';
import { broadcastSchedulerService } from './services/broadcast/broadcast-scheduler.service';
import { adminNotificationService } from './services/notifications/admin-notification.service';
import { conversationSessionRepository } from './repositories/conversation-session.repository';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Create Express application with middleware
 */
function createApp(): Express {
  const app = express();

  // Trust proxy headers from reverse proxies on private networks (Nginx Proxy
  // Manager, Cloudflare Tunnel, etc.). Override with TRUST_PROXY. Trusting
  // `true` took req.ip from the left-most X-Forwarded-For entry, which the
  // client controls — that let clients spoof the key behind the login rate
  // limit.
  app.set('trust proxy', parseTrustProxy(env.TRUST_PROXY));

  // Security middleware with relaxed CSP for reverse proxy compatibility
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          mediaSrc: ["'self'"],
          frameSrc: ["'none'"],
          // Helmet enables upgrade-insecure-requests by default, which rewrites
          // every http:// subresource to https://. WAMR serves plain HTTP, so on
          // a LAN address (http://SERVER_IP:9002) that turns the JS and CSS
          // requests into failed TLS handshakes and the UI renders blank.
          // Behind an HTTPS reverse proxy the page is already https and its
          // same-origin assets are too, so the directive buys nothing there.
          upgradeInsecureRequests: null,
        },
      },
      // Pointless over plain HTTP (browsers ignore it on an insecure origin) and
      // the proxy owns this header when TLS is terminated upstream.
      strictTransportSecurity: false,
      crossOriginEmbedderPolicy: false,
    })
  );
  app.use(
    cors({
      origin: (origin, callback) => {
        if (isAllowedCorsOrigin(origin, env.CORS_ORIGIN)) {
          return callback(null, true);
        }
        callback(new Error('Not allowed by CORS'));
      },
      credentials: true,
    })
  );

  // Body parsing middleware
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // Cookie parser middleware
  app.use(cookieParser());

  // Health check endpoint (no auth required, no rate limit)
  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    });
  });

  // API routes (auth routes have their own rate limiting in controllers)
  app.use('/api/auth', authRoutes);

  // WebAuthn routes own their rate limiting; login endpoints must stay public.
  app.use('/api/webauthn', webauthnRoutes);

  // Setup routes - no rate limiting (setup wizard must be accessible)
  app.use('/api/setup', setupRoutes);

  // Apply rate limiting to non-auth, non-setup API routes
  app.use('/api', adminRateLimiter);

  // Register WhatsApp routes
  app.use('/api/whatsapp', whatsappRoutes);

  // Register services routes
  app.use('/api/services', servicesRoutes);

  // Register requests routes
  app.use('/api/requests', requestsRoutes);

  // Register settings routes
  app.use('/api/settings', settingsRoutes);

  // Register contacts routes
  app.use('/api/contacts', contactsRoutes);

  // Register admin notification routes
  app.use('/api/admin-notifications', adminNotificationRoutes);

  // Register system routes
  app.use('/api/system', systemRoutes);

  // Register broadcast routes
  app.use('/api/broadcasts', broadcastRoutes);

  // TODO: Register remaining route modules when created
  // app.use('/api/stats', statsRoutes);

  // Serve static frontend files (for combined container)
  const publicPath = path.join(__dirname, '..', 'public');
  app.use(express.static(publicPath));

  // SPA fallback: serve index.html for all non-API routes
  app.get('*', (req, res, next) => {
    // Skip if it's an API route or health check
    if (req.path.startsWith('/api') || req.path === '/health') {
      return next();
    }
    res.sendFile(path.join(publicPath, 'index.html'));
  });

  // 404 handler for API routes only
  app.use('/api/*', notFoundHandler);

  // Global error handler (must be last)
  app.use(errorHandler);

  return app;
}

/**
 * Start server
 */
async function startServer(): Promise<HttpServer> {
  const app = createApp();
  const httpServer = createServer(app);

  // Initialize WebSocket service
  const io = webSocketService.initialize(httpServer);

  // Initialize QR code emitter with Socket.IO
  qrCodeEmitterService.setSocketServer(io);

  // Setup WhatsApp client event handlers
  whatsappClientService.onQRCode((qr) => {
    qrCodeEmitterService.emitQRCode(qr);
  });

  whatsappClientService.onReady(() => {
    // Note: Connection status is already emitted by whatsapp-client.service.ts ready handler
    // No need to emit again here to avoid duplicates

    // Initialize message handler when WhatsApp is ready
    logger.info('WhatsApp client ready, initializing message handler');
    messageHandlerService.initialize();

    // Start media monitoring service
    logger.info('Starting media monitoring service');
    mediaMonitoringService.start();

    // Start broadcast scheduler (polls for due/recurring sends)
    logger.info('Starting broadcast scheduler');
    broadcastSchedulerService.start();

    // Start pending-reminder ticker (digests PENDING requests to admin)
    logger.info('Starting pending request reminder ticker');
    adminNotificationService
      .startPendingReminderTicker()
      .catch((e) => logger.error({ error: e }, 'Pending request reminder ticker failed to start'));

    // Periodically clean up expired conversation sessions (every hour)
    setInterval(
      () => {
        conversationSessionRepository.cleanupExpired().catch((error) => {
          logger.error({ error }, 'Error cleaning up expired sessions');
        });
      },
      60 * 60 * 1000
    );
  });

  whatsappClientService.onDisconnected(() => {
    qrCodeEmitterService.emitConnectionStatus('disconnected');
  });

  // Start HTTP server
  const port = env.PORT;
  httpServer.listen(port, () => {
    logger.info(
      {
        port,
        env: env.NODE_ENV,
      },
      'Server started successfully'
    );
  });

  return httpServer;
}

/**
 * Graceful shutdown handler
 */
function setupGracefulShutdown(httpServer: HttpServer): void {
  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Received shutdown signal');

    try {
      // Close HTTP server (stops accepting new connections)
      httpServer.close(() => {
        logger.info('HTTP server closed');
      });

      // Stop media monitoring service
      logger.info('Stopping media monitoring service');
      mediaMonitoringService.stop();

      // Stop pending-reminder ticker
      logger.info('Stopping pending request reminder ticker');
      adminNotificationService.stopPendingReminderTicker();

      // Close WhatsApp connection
      await whatsappClientService.disconnect();

      // Close WebSocket connections
      webSocketService.close();

      // Close database connection
      closeDatabaseConnection();

      // Exit process
      logger.info('Graceful shutdown completed');
      process.exit(0);
    } catch (error) {
      logger.error({ error }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  // Listen for termination signals
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // Handle uncaught errors
  process.on('uncaughtException', (error) => {
    logger.fatal({ error }, 'Uncaught exception');
    process.exit(1);
  });

  process.on('unhandledRejection', (reason, _promise) => {
    // Extract more details for debugging
    const details = {
      reason,
      reasonType: reason instanceof Error ? reason.constructor.name : typeof reason,
      reasonMessage: reason instanceof Error ? reason.message : String(reason),
      reasonStack: reason instanceof Error ? reason.stack : undefined,
    };
    logger.fatal(details, 'Unhandled promise rejection');
    process.exit(1);
  });
}

/**
 * Main entry point
 */
async function main(): Promise<void> {
  try {
    logger.info(
      {
        logLevel: env.LOG_LEVEL,
        nodeEnv: env.NODE_ENV,
        port: env.PORT,
      },
      'Starting WAMR backend...'
    );

    // Start server
    const httpServer = await startServer();

    // Initialize WhatsApp session (auto-reconnect if session exists)
    await whatsappSessionService.initialize();

    // Note: Message handler is initialized in onReady callback above

    // Setup graceful shutdown
    setupGracefulShutdown(httpServer);
  } catch (error) {
    logger.fatal({ error }, 'Failed to start server');
    process.exit(1);
  }
}

// Start application if this file is executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}

export { createApp, startServer };
