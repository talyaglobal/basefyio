import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class ResetPreviewBranchDto {
  /** The branch name, typed again to confirm that the branch is recreated from its parent. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  confirm!: string;
}
