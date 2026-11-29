import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  ApplyCallAnalysisSchema,
  ReportFilterSchema,
  TelephonySettingsSchema,
  z,
} from '@crm/contracts';
import { CurrentPrincipal, Public } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { requireOrg } from '../common/scope';
import { ApiZodBody, ZBody, ZQuery } from '../common/zod';
import { CallsService } from './calls.service';

const BrandQ = z.object({ brandId: z.uuid() });

/** Cloud telephony, call recording and AI call analysis (A-055). */
@ApiTags('calls')
@Controller()
export class CallsController {
  constructor(private readonly calls: CallsService) {}

  @Get('telephony-settings')
  settings(@CurrentPrincipal() p: Principal, @ZQuery(BrandQ) q: z.infer<typeof BrandQ>) {
    return this.calls.settings(requireOrg(p), q.brandId);
  }

  @Patch('telephony-settings')
  @ApiZodBody(TelephonySettingsSchema)
  updateSettings(
    @CurrentPrincipal() p: Principal,
    @ZQuery(BrandQ) q: z.infer<typeof BrandQ>,
    @ZBody(TelephonySettingsSchema) body: z.infer<typeof TelephonySettingsSchema>,
  ) {
    return this.calls.updateSettings(requireOrg(p), q.brandId, body);
  }

  /** Click-to-call: the provider rings the executive's phone, then the student. */
  @Post('leads/:id/calls/dial')
  dial(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.calls.dial(requireOrg(p), id);
  }

  @Get('leads/:id/call-records')
  forLead(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.calls.forLead(requireOrg(p), id);
  }

  /** Plays a recording: a 5-minute signed link (redirect), or the audio itself in development. Audited. */
  @Get('calls/:activityId/recording')
  async recording(
    @CurrentPrincipal() p: Principal,
    @Param('activityId', ParseUUIDPipe) activityId: string,
    @Res() res: Response,
  ) {
    const r = await this.calls.playback(requireOrg(p), activityId);
    res.setHeader('Cache-Control', 'private, no-store');
    if (r.url) return res.redirect(302, r.url);
    res.setHeader('Content-Type', r.contentType ?? 'application/octet-stream');
    res.send(r.body);
  }

  @Post('call-analyses/:id/apply')
  @ApiZodBody(ApplyCallAnalysisSchema)
  apply(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(ApplyCallAnalysisSchema) body: z.infer<typeof ApplyCallAnalysisSchema>,
  ) {
    return this.calls.apply(requireOrg(p), id, body);
  }

  @Get('reports/call-quality')
  quality(
    @CurrentPrincipal() p: Principal,
    @ZQuery(ReportFilterSchema) q: z.infer<typeof ReportFilterSchema>,
  ) {
    return this.calls.qualityReport(requireOrg(p), q);
  }

  /** Provider: a call ended (signed). */
  @Public()
  @ApiExcludeEndpoint()
  @Post('webhooks/telephony/:provider')
  @HttpCode(200)
  event(
    @Param('provider') provider: string,
    @Req() req: RawBodyRequest<Request>,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    return this.calls.event(provider, req.rawBody, headers);
  }

  /** Provider: an incoming call — who should answer, and whether to record (signed). */
  @Public()
  @ApiExcludeEndpoint()
  @Post('webhooks/telephony/:provider/route')
  @HttpCode(200)
  route(
    @Param('provider') provider: string,
    @Req() req: RawBodyRequest<Request>,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    return this.calls.route(provider, req.rawBody, headers);
  }
}
