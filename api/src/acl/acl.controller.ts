import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsIn, IsString, MinLength } from 'class-validator';
import { OrgRole } from '@prisma/client';
import { OrganizationMemberGuard } from '../common/guards/organization-member.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { AclService } from './acl.service';

class UpsertAclDto {
  @IsIn(['user', 'role'])
  principalType!: 'user' | 'role';

  @IsString()
  @MinLength(1)
  principalId!: string;

  @IsIn(['read', 'write', 'admin'])
  permission!: 'read' | 'write' | 'admin';
}

@Controller()
@UseGuards(OrganizationMemberGuard, RolesGuard)
export class AclController {
  constructor(private readonly acl: AclService) {}

  @Get('organizations/:orgId/knowledge-bases/:kbId/acls')
  @Roles(OrgRole.admin, OrgRole.owner)
  async listKb(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('kbId', ParseUUIDPipe) kbId: string,
  ) {
    await this.acl.assertKbInOrganization(orgId, kbId);
    return this.acl.listKbAcls(kbId);
  }

  @Post('organizations/:orgId/knowledge-bases/:kbId/acls')
  @Roles(OrgRole.admin, OrgRole.owner)
  async upsertKb(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('kbId', ParseUUIDPipe) kbId: string,
    @Body() dto: UpsertAclDto,
  ) {
    await this.acl.assertKbInOrganization(orgId, kbId);
    return this.acl.upsertKbAcl({ knowledgeBaseId: kbId, ...dto });
  }

  @Delete('organizations/:orgId/knowledge-bases/:kbId/acls/:aclId')
  @Roles(OrgRole.admin, OrgRole.owner)
  async deleteKb(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('kbId', ParseUUIDPipe) kbId: string,
    @Param('aclId') aclId: string,
  ) {
    await this.acl.assertKbInOrganization(orgId, kbId);
    return this.acl.deleteKbAcl(aclId, kbId);
  }

  @Get('organizations/:orgId/documents/:docId/acls')
  @Roles(OrgRole.admin, OrgRole.owner)
  async listDoc(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('docId', ParseUUIDPipe) docId: string,
  ) {
    await this.acl.assertDocInOrganization(orgId, docId);
    return this.acl.listDocAcls(docId);
  }

  @Post('organizations/:orgId/documents/:docId/acls')
  @Roles(OrgRole.admin, OrgRole.owner)
  async upsertDoc(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @Body() dto: UpsertAclDto,
  ) {
    await this.acl.assertDocInOrganization(orgId, docId);
    return this.acl.upsertDocAcl({ documentId: docId, ...dto });
  }

  @Delete('organizations/:orgId/documents/:docId/acls/:aclId')
  @Roles(OrgRole.admin, OrgRole.owner)
  async deleteDoc(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @Param('aclId') aclId: string,
  ) {
    await this.acl.assertDocInOrganization(orgId, docId);
    return this.acl.deleteDocAcl(aclId, docId);
  }
}
