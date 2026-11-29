import './common/bigint-json';
import { DynamicModule, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { APP_CONFIG, AppConfig } from './config';
import { Clock, SystemClock } from './common/clock';
import { HttpErrorFilter } from './common/http-exception.filter';
import { DbModule } from './db/db.module';
import { RedisModule } from './redis.module';
import { AuditModule } from './audit/audit.module';
import { MailModule } from './mail/mail.module';
import { AuthModule } from './auth/auth.module';
import { AuthGuard } from './auth/auth.guard';
import { CsrfMiddleware } from './auth/csrf.middleware';
import { intakeLimit, sessionTracker } from './common/throttle';
import { HealthController } from './health/health.controller';
import { OrganizationsAdminController } from './platform/organizations.controller';
import { OrganizationsAdminService } from './platform/organizations.service';
import { OrganizationController } from './organization/organization.controller';
import { BrandsController } from './brands/brands.controller';
import { BrandsService } from './brands/brands.service';
import { TeamsController } from './teams/teams.controller';
import { TeamsService } from './teams/teams.service';
import { UsersController } from './users/users.controller';
import { UsersService } from './users/users.service';
import { RolesController } from './roles/roles.controller';
import { RolesService } from './roles/roles.service';
import { CatalogController } from './catalog/catalog.controller';
import { CatalogService } from './catalog/catalog.service';
import { SettingsController } from './settings/settings.controller';
import { SettingsService } from './settings/settings.service';
import { IntakeController } from './leads/intake.controller';
import { LeadsController } from './leads/leads.controller';
import { IntakeService } from './leads/intake.service';
import { IntakeKeyResolver } from './leads/intake-keys';
import { LeadsService } from './leads/leads.service';
import { LeadConfigService } from './leads/lead-config.service';
import { IntakeAdminService } from './leads/intake-admin.service';
import { DuplicateDetector } from './leads/duplicate-detector';
import { DuplicatesService } from './leads/duplicates.service';
import { AllocationController } from './allocation/allocation.controller';
import { AllocationService } from './allocation/allocation.service';
import { AllocationAdminService } from './allocation/allocation-admin.service';
import { NotificationsService } from './allocation/notifications.service';
import { JobsService } from './jobs/jobs.service';
import { WorkerService } from './jobs/worker.service';
import { InternalController } from './jobs/internal.controller';
import { SlaClockService } from './work/sla-clock.service';
import { TaskCoreService } from './work/task-core.service';
import { SlaHandlersService } from './work/sla-handlers.service';
import { WorkService } from './work/work.service';
import { WorkController } from './work/work.controller';
import { EngagementController } from './engagement/engagement.controller';
import { EngagementService } from './engagement/engagement.service';
import { AppointmentsService } from './engagement/appointments.service';
import { TemplatesService } from './engagement/templates.service';
import { buildProviderRegistry, ProviderRegistry } from './engagement/providers';
import { PipelineController } from './pipeline/pipeline.controller';
import { PipelineService } from './pipeline/pipeline.service';
import { QuotationsService } from './pipeline/quotations.service';
import { RecoveryController } from './recovery/recovery.controller';
import { RecoveryService } from './recovery/recovery.service';
import { AdmissionsController } from './admissions/admissions.controller';
import { AdmissionsService } from './admissions/admissions.service';
import { AdmissionConfigService } from './admissions/admission-config.service';
import { DbDocumentStorage, DocumentStorage } from './admissions/document-storage';
import { DownloadLinks } from './admissions/download-links';
import { buildLmsRegistry, LmsRegistry } from './admissions/lms';
import { FinanceController } from './finance/finance.controller';
import { FinanceService } from './finance/finance.service';
import { buildGatewayRegistry, GatewayRegistry } from './finance/gateway';
import { AiController } from './ai/ai.controller';
import { SecretBox } from './common/secret-box';
import { buildMetaClient, MetaClient } from './leads/meta';
import { MetaController } from './leads/meta.controller';
import { buildPushProvider, PushProvider } from './push/push';
import { PushController } from './push/push.controller';
import { PushService } from './push/push.service';
import { MetaService, SECRET_BOX } from './leads/meta.service';
import { StatusService } from './jobs/status.service';
import { AiService } from './ai/ai.service';
import { buildCallAnalyzer, CallAnalyzer } from './calls/analyzer';
import { CallsController } from './calls/calls.controller';
import { CallsService } from './calls/calls.service';
import { buildRecordingStorage, RecordingStorage } from './calls/storage';
import { buildSpeechToText, SpeechToText } from './calls/stt';
import { MessagingController } from './messaging/messaging.controller';
import { MessagingService } from './messaging/messaging.service';
import { AssistantService } from './assistant/assistant.service';
import { AssistantProvider, buildAssistantProvider } from './assistant/provider';
import { DigestService } from './insights/digest.service';
import { InsightsController } from './insights/insights.controller';
import { InsightsService } from './insights/insights.service';
import { ReportsController } from './reports/reports.controller';
import { ReportsService } from './reports/reports.service';
import { TargetsService } from './reports/targets.service';

@Module({})
export class AppModule implements NestModule {
  static forRoot(config: AppConfig): DynamicModule {
    intakeLimit.perMinute = config.INTAKE_PER_MINUTE;
    return {
      module: AppModule,
      imports: [
        CoreModule.forRoot(config),
        LoggerModule.forRoot({
          pinoHttp: {
            level: config.NODE_ENV === 'test' ? 'silent' : 'info',
            genReqId: (req: IncomingMessage) =>
              (req.headers['x-request-id'] as string) || randomUUID(),
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'res.headers["set-cookie"]',
            ],
            transport:
              config.NODE_ENV === 'development'
                ? { target: 'pino-pretty', options: { singleLine: true } }
                : undefined,
          },
        }),
        ThrottlerModule.forRoot({
          // Per session (or per IP + e-mail for logins), plus a per-IP flood ceiling (Phase 15, SECURITY-REVIEW S7).
          throttlers: [
            {
              name: 'default',
              ttl: 60_000,
              limit: config.THROTTLE_PER_MINUTE,
              getTracker: sessionTracker,
            },
            {
              name: 'ip',
              ttl: 60_000,
              limit: config.THROTTLE_IP_PER_MINUTE,
              getTracker: (req: Record<string, unknown>) => String(req.ip ?? 'unknown'),
            },
          ],
          // Tests exercise many logins; they opt into throttling explicitly with this header.
          skipIf: (ctx) =>
            config.NODE_ENV === 'test' &&
            !ctx.switchToHttp().getRequest().headers['x-test-rate-limit'],
        }),
        DbModule,
        RedisModule,
        AuditModule,
        MailModule,
        AuthModule,
      ],
      controllers: [
        HealthController,
        OrganizationsAdminController,
        OrganizationController,
        BrandsController,
        TeamsController,
        UsersController,
        RolesController,
        CatalogController,
        SettingsController,
        IntakeController,
        LeadsController,
        AllocationController,
        WorkController,
        EngagementController,
        PipelineController,
        RecoveryController,
        AdmissionsController,
        FinanceController,
        ReportsController,
        AiController,
        MetaController,
        PushController,
        InsightsController,
        MessagingController,
        CallsController,
        InternalController,
      ],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpErrorFilter },
        OrganizationsAdminService,
        BrandsService,
        TeamsService,
        UsersService,
        RolesService,
        CatalogService,
        SettingsService,
        IntakeService,
        IntakeKeyResolver,
        LeadsService,
        LeadConfigService,
        IntakeAdminService,
        DuplicateDetector,
        DuplicatesService,
        AllocationService,
        AllocationAdminService,
        NotificationsService,
        JobsService,
        WorkerService,
        StatusService,
        SlaClockService,
        TaskCoreService,
        SlaHandlersService,
        WorkService,
        EngagementService,
        AppointmentsService,
        TemplatesService,
        PipelineService,
        QuotationsService,
        RecoveryService,
        AdmissionsService,
        AdmissionConfigService,
        FinanceService,
        ReportsService,
        TargetsService,
        AiService,
        MetaService,
        PushService,
        InsightsService,
        MessagingService,
        CallsService,
        {
          provide: RecordingStorage,
          useFactory: (c: AppConfig) => buildRecordingStorage(c),
          inject: [APP_CONFIG],
        },
        {
          provide: SpeechToText,
          useFactory: (c: AppConfig) => buildSpeechToText(c.NODE_ENV),
          inject: [APP_CONFIG],
        },
        {
          provide: CallAnalyzer,
          useFactory: (c: AppConfig) =>
            buildCallAnalyzer(c.NODE_ENV, c.ANTHROPIC_API_KEY, c.ASSISTANT_PROVIDER),
          inject: [APP_CONFIG],
        },
        AssistantService,
        DigestService,
        {
          provide: AssistantProvider,
          useFactory: (c: AppConfig) =>
            buildAssistantProvider(c.NODE_ENV, c.ANTHROPIC_API_KEY, c.ASSISTANT_PROVIDER),
          inject: [APP_CONFIG],
        },
        {
          provide: PushProvider,
          useFactory: (c: AppConfig) => buildPushProvider(c.NODE_ENV, c.EXPO_ACCESS_TOKEN),
          inject: [APP_CONFIG],
        },
        {
          provide: MetaClient,
          useFactory: (c: AppConfig) =>
            buildMetaClient(c.NODE_ENV, c.META_GRAPH_VERSION, c.META_APP_SECRET),
          inject: [APP_CONFIG],
        },
        {
          provide: SECRET_BOX,
          // Development/test fall back to a fixed, labelled key; production needs SECRETS_KEY.
          useFactory: (c: AppConfig) =>
            c.SECRETS_KEY
              ? new SecretBox(c.SECRETS_KEY)
              : c.NODE_ENV === 'production'
                ? null
                : new SecretBox('00'.repeat(16) + 'de'.repeat(16)),
          inject: [APP_CONFIG],
        },
        {
          provide: GatewayRegistry,
          useFactory: (c: AppConfig) => buildGatewayRegistry(c.NODE_ENV, c.SANDBOX_GATEWAY_SECRET),
          inject: [APP_CONFIG],
        },
        DownloadLinks,
        { provide: DocumentStorage, useClass: DbDocumentStorage },
        {
          provide: LmsRegistry,
          useFactory: (c: AppConfig) => buildLmsRegistry(c.NODE_ENV),
          inject: [APP_CONFIG],
        },
        {
          provide: ProviderRegistry,
          useFactory: (c: AppConfig) => buildProviderRegistry(c.NODE_ENV),
          inject: [APP_CONFIG],
        },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CsrfMiddleware).forRoutes('*');
  }
}

@Module({})
class CoreModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: CoreModule,
      global: true,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: Clock, useClass: SystemClock },
      ],
      exports: [APP_CONFIG, Clock],
    };
  }
}
