import { IsString, IsNotEmpty, IsOptional, Matches, MaxLength } from 'class-validator';

const ID = /^[A-Za-z0-9_-]{1,128}$/;

export class ConnectBuildfyioDto {
  /** Buildfyio API token (`bfy_...`). Optional when the project is already connected: the stored one is reused. */
  @IsString()
  @IsOptional()
  @MaxLength(512)
  token?: string;

  @IsString()
  @IsNotEmpty()
  @Matches(ID, { message: 'orgId must be a Buildfyio workspace id', context: { code: 'BUILDFYIO_WORKSPACE_ID_INVALID' } })
  orgId!: string;

  @IsString()
  @IsNotEmpty()
  @Matches(ID, { message: 'projectId must be a Buildfyio project id', context: { code: 'BUILDFYIO_PROJECT_ID_INVALID' } })
  projectId!: string;
}
