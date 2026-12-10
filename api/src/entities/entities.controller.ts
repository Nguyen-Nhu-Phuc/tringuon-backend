import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { EntityType, OrgRole } from '@prisma/client';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { OrganizationMemberGuard } from '../common/guards/organization-member.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { AuthUser } from '../auth/types/auth-user.type';
import { EntitiesService } from './entities.service';

class ListEntitiesQuery {
  @IsOptional()
  @IsEnum(EntityType)
  type?: EntityType;

  @IsOptional()
  @IsString()
  q?: string;
}

@Controller()
@UseGuards(OrganizationMemberGuard, RolesGuard)
export class EntitiesController {
  constructor(private readonly entities: EntitiesService) {}

  @Roles(OrgRole.viewer)
  @Get('organizations/:orgId/entities')
  list(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
    @Query() query: ListEntitiesQuery,
  ) {
    if (query.q) {
      return this.entities.searchPeople(orgId, query.q, user.id);
    }
    return this.entities.list(orgId, query.type);
  }

  @Roles(OrgRole.admin, OrgRole.owner)
  @Post('organizations/:orgId/entities/rebuild')
  rebuild(@Param('orgId', ParseUUIDPipe) orgId: string) {
    return this.entities.rebuildGraph(orgId);
  }

  @Roles(OrgRole.viewer)
  @Get('organizations/:orgId/documents/:docId/entities')
  forDocument(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.entities.relatedToDocument(orgId, docId, user.id);
  }
}
