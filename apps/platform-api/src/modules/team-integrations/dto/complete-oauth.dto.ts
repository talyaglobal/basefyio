import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** The dashboard finishing a GitHub, Vercel or Buildfyio team connection: what the provider sent back. */
export class CompleteTeamOAuthDto {
  @IsIn(['github', 'vercel', 'buildfyio'])
  provider!: 'github' | 'vercel' | 'buildfyio';

  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  state!: string;
}
