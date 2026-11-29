import { Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  ConversationListQuerySchema,
  ConversationReplySchema,
  ConvertConversationSchema,
  DismissConversationSchema,
  MessagingChannelSchema,
  MessagingSettingsSchema,
  UpdateMessagingChannelSchema,
  z,
} from '@crm/contracts';
import { CurrentPrincipal } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { requireOrg } from '../common/scope';
import { ApiZodBody, ZBody, ZQuery } from '../common/zod';
import { MessagingService } from './messaging.service';

const BrandQ = z.object({ brandId: z.uuid() });

/** Chat leads (A-054): channels, rules, the Messages inbox and replies. The webhook is /webhooks/meta. */
@ApiTags('messaging')
@Controller()
export class MessagingController {
  constructor(private readonly messaging: MessagingService) {}

  @Get('messaging-channels')
  channels(@CurrentPrincipal() p: Principal, @ZQuery(BrandQ) q: z.infer<typeof BrandQ>) {
    return this.messaging.listChannels(requireOrg(p), q.brandId);
  }

  @Post('messaging-channels')
  @ApiZodBody(MessagingChannelSchema)
  createChannel(
    @CurrentPrincipal() p: Principal,
    @ZBody(MessagingChannelSchema) body: z.infer<typeof MessagingChannelSchema>,
  ) {
    return this.messaging.createChannel(requireOrg(p), body);
  }

  @Patch('messaging-channels/:id')
  @ApiZodBody(UpdateMessagingChannelSchema)
  updateChannel(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(UpdateMessagingChannelSchema) body: z.infer<typeof UpdateMessagingChannelSchema>,
  ) {
    return this.messaging.updateChannel(requireOrg(p), id, body);
  }

  @Get('messaging-settings')
  settings(@CurrentPrincipal() p: Principal, @ZQuery(BrandQ) q: z.infer<typeof BrandQ>) {
    return this.messaging.settings(requireOrg(p), q.brandId);
  }

  @Patch('messaging-settings')
  @ApiZodBody(MessagingSettingsSchema)
  updateSettings(
    @CurrentPrincipal() p: Principal,
    @ZQuery(BrandQ) q: z.infer<typeof BrandQ>,
    @ZBody(MessagingSettingsSchema) body: z.infer<typeof MessagingSettingsSchema>,
  ) {
    return this.messaging.updateSettings(requireOrg(p), q.brandId, body);
  }

  @Get('conversations')
  list(
    @CurrentPrincipal() p: Principal,
    @ZQuery(ConversationListQuerySchema) q: z.infer<typeof ConversationListQuerySchema>,
  ) {
    return this.messaging.list(requireOrg(p), q);
  }

  @Get('conversations/:id')
  get(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.messaging.get(requireOrg(p), id);
  }

  @Get('leads/:id/conversations')
  forLead(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.messaging.forLead(requireOrg(p), id);
  }

  @Post('conversations/:id/convert')
  @ApiZodBody(ConvertConversationSchema)
  convert(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(ConvertConversationSchema) body: z.infer<typeof ConvertConversationSchema>,
  ) {
    return this.messaging.convert(requireOrg(p), id, body);
  }

  @Post('conversations/:id/dismiss')
  @ApiZodBody(DismissConversationSchema)
  dismiss(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(DismissConversationSchema) body: z.infer<typeof DismissConversationSchema>,
  ) {
    return this.messaging.dismiss(requireOrg(p), id, body);
  }

  @Post('conversations/:id/reply')
  @ApiZodBody(ConversationReplySchema)
  reply(
    @CurrentPrincipal() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(ConversationReplySchema) body: z.infer<typeof ConversationReplySchema>,
  ) {
    return this.messaging.reply(requireOrg(p), id, body);
  }
}
