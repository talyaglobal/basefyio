import 'reflect-metadata';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { CodedValidationPipe } from './coded-validation.pipe';

class Row {
  @IsString() schema!: string;
}
class Dto {
  @IsString() @MinLength(3) @MaxLength(60) name!: string;
  @IsOptional() @IsInt() @Max(10) size?: number;
  @IsOptional() @IsIn(['a', 'b']) kind?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(1) @IsString({ each: true }) tags?: string[];
  @IsOptional() @ValidateNested({ each: true }) @Type(() => Row) rows?: Row[];
  @IsOptional() @Matches(/^x/, { message: 'own must start with x' }) own?: string;
  @IsOptional() @Matches(/^x/, { message: 'coded must start with x', context: { code: 'CODED_FORMAT', details: { start: 'x' } } }) coded?: string;
}

describe('field errors of a refused body', () => {
  const pipe = new CodedValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const refuse = async (value: object): Promise<any> => {
    try {
      await pipe.transform(value, { type: 'body', metatype: Dto });
    } catch (e: any) {
      return e.getResponse();
    }
    throw new Error('accepted');
  };

  it.each([
    [{ name: 'ab' }, 'name must be longer than or equal to 3 characters', { field: 'name', code: 'FIELD_TOO_SHORT', params: { min: 3 } }],
    [{ name: 'x'.repeat(61) }, 'name must be shorter than or equal to 60 characters', { field: 'name', code: 'FIELD_TOO_LONG', params: { max: 60 } }],
    [{ name: 'abc', size: 11 }, 'size must not be greater than 10', { field: 'size', code: 'FIELD_TOO_BIG', params: { max: 10 } }],
    [{ name: 'abc', kind: 'c' }, 'kind must be one of the following values: a, b', { field: 'kind', code: 'FIELD_NOT_ALLOWED', params: { allowed: 'a, b' } }],
    [{ name: 'abc', nope: 1 }, 'property nope should not exist', { field: 'nope', code: 'FIELD_UNKNOWN' }],
    [{ name: 'abc', rows: [{ schema: 1 }] }, 'rows.0.schema must be a string', { field: 'rows.0.schema', code: 'FIELD_NOT_TEXT' }],
  ])('%j keeps its message and names the rule', async (value, message, field) => {
    const body = await refuse(value);
    expect(body).toMatchObject({ message: [message], details: { fields: [field] } });
    // Pages take an answer without a code for a list of messages (admin-ui auth-refusal.ts).
    expect(body.code).toBeUndefined();
  });

  it('leaves the code out where the sentence is not the one of the rule', async () => {
    expect((await refuse({ name: 'abc', own: 'y' })).details.fields).toEqual([{ field: 'own' }]);
    expect((await refuse({ name: 'abc', tags: [1] })).details.fields).toEqual([{ field: 'tags' }]);
  });

  it('a rule with a code of its own keeps it, alone and beside others', async () => {
    expect(await refuse({ name: 'abc', coded: 'y' })).toMatchObject({ code: 'CODED_FORMAT', details: { start: 'x' } });
    expect((await refuse({ name: 'ab', coded: 'y' })).details.fields).toEqual([
      { field: 'name', code: 'FIELD_TOO_SHORT', params: { min: 3 } },
      { field: 'coded', code: 'CODED_FORMAT', params: { start: 'x' } },
    ]);
  });
});
