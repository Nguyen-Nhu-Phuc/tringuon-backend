import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { OrgRole } from '@prisma/client';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { Request, Response } from 'express';
import { OAuthFlowService } from '../auth/oauth-flow.service';
import type { AuthUser } from '../auth/types/auth-user.type';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { OrganizationMemberGuard } from '../common/guards/organization-member.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { ConnectorsService } from './connectors.service';
import { DRIVE_SCOPE, driveOAuthConfig } from './drive-credentials';

class ConnectGoogleDriveDto {
  @IsOptional()
  @IsUUID()
  connectorId?: string;

  @IsOptional()
  @IsUUID()
  knowledgeBaseId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  folder?: string;
}

type DriveAttempt = {
  orgId: string;
  userId: string;
  connectorId?: string;
  name: string;
  knowledgeBaseId: string;
  folderId: string;
};

@Controller()
export class DriveOAuthController {
  constructor(
    private readonly connectors: ConnectorsService,
    private readonly config: ConfigService,
    private readonly flow: OAuthFlowService,
  ) {}

  @UseGuards(OrganizationMemberGuard, RolesGuard)
  @Roles(OrgRole.admin, OrgRole.owner)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('organizations/:orgId/connectors/google-drive/oauth')
  async begin(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: ConnectGoogleDriveDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { clientId } = this.credentials();
    const folder = dto.folder?.trim();
    const folderId = folder?.startsWith('https://')
      ? /^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)(?:[/?#]|$)/.exec(
          folder,
        )?.[1]
      : folder;
    const target = await this.connectors.driveTarget(orgId, user.id, {
      ...dto,
      folderId,
    });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set(
      'redirect_uri',
      this.flow.callbackUrl('connectors/google-drive/callback'),
    );
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', `openid email ${DRIVE_SCOPE}`);
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent select_account');
    return this.flow.begin(
      'drive',
      {
        orgId,
        userId: user.id,
        folderId: target.folderId,
        knowledgeBaseId: target.knowledgeBaseId,
        name: target.name,
        ...(dto.connectorId ? { connectorId: dto.connectorId } : {}),
      },
      res,
      url,
    );
  }

  @Public()
  @Get('connectors/google-drive/callback')
  async callback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const redirect = this.flow.webUrl('/app/connectors?drive=failed');
    try {
      const { verifier, payload } = await this.flow.consume<DriveAttempt>(
        state,
        ['drive'],
        req,
        res,
      );
      if (!code) return res.redirect(303, redirect.toString());
      const { clientId, clientSecret } = this.credentials();
      const { accessToken, refreshToken } = await this.flow.exchange(
        'https://oauth2.googleapis.com/token',
        {
          client_id: clientId,
          client_secret: clientSecret,
          code,
          grant_type: 'authorization_code',
          code_verifier: verifier,
          redirect_uri: this.flow.callbackUrl(
            'connectors/google-drive/callback',
          ),
        },
      );
      if (!refreshToken)
        throw new BadRequestException('Google did not grant offline access');
      const folderUrl = new URL(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(payload.folderId)}`,
      );
      folderUrl.searchParams.set(
        'fields',
        'mimeType,trashed,capabilities(canListChildren)',
      );
      folderUrl.searchParams.set('supportsAllDrives', 'true');
      const headers = { Authorization: `Bearer ${accessToken}` };
      const [folderRes, profileRes] = await Promise.all([
        fetch(folderUrl, { headers, signal: AbortSignal.timeout(15_000) }),
        fetch('https://openidconnect.googleapis.com/v1/userinfo', {
          headers,
          signal: AbortSignal.timeout(15_000),
        }),
      ]);
      if (!folderRes.ok || !profileRes.ok)
        throw new BadRequestException(
          'Could not verify the Drive folder or account',
        );
      const folder = (await folderRes.json()) as {
        mimeType?: string;
        trashed?: boolean;
        capabilities?: { canListChildren?: boolean };
      };
      const profile = (await profileRes.json()) as {
        email?: string;
        email_verified?: boolean;
      };
      if (
        folder.mimeType !== 'application/vnd.google-apps.folder' ||
        folder.trashed ||
        !folder.capabilities?.canListChildren ||
        !profile.email ||
        !profile.email_verified
      ) {
        throw new BadRequestException(
          'The selected account cannot read this Drive folder',
        );
      }
      await this.connectors.connectDrive(
        payload.orgId,
        payload.userId,
        payload,
        {
          email: profile.email,
          refreshToken,
        },
      );
      redirect.searchParams.set('drive', 'connected');
    } catch {
      // Callback redirects with a status only. Do not expose Google tokens or response bodies.
    }
    return res.redirect(303, redirect.toString());
  }

  @UseGuards(OrganizationMemberGuard, RolesGuard)
  @Roles(OrgRole.admin, OrgRole.owner)
  @Delete('organizations/:orgId/connectors/:connectorId/google-drive/oauth')
  disconnect(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('connectorId', ParseUUIDPipe) connectorId: string,
  ) {
    return this.connectors.disconnectDrive(orgId, connectorId);
  }

  private credentials() {
    try {
      return driveOAuthConfig(this.config);
    } catch {
      throw new ServiceUnavailableException(
        'Google Drive OAuth is not configured',
      );
    }
  }
}
