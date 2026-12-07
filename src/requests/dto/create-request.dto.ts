import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateItemDto {
  @IsString()
  @Matches(/\S/, { message: 'description must not be blank' })
  @MaxLength(500)
  description!: string;

  // IsInt rejects decimals and numeric strings ("2"); no implicit conversion is enabled.
  @IsInt()
  @Min(1)
  @Max(2147483647) // column is int
  quantity!: number;

  @IsInt()
  @Min(0)
  unitPriceMinor!: number;
}

/**
 * Unknown fields (totalMinor, tenantId, status, ...) are rejected with 400 by
 * ValidationPipe({ whitelist, forbidNonWhitelisted }); they are never silently dropped.
 */
export class CreateRequestDto {
  @IsString()
  @IsNotEmpty()
  venueId!: string;

  // Only SGD is accepted; checked in the service to return UNSUPPORTED_CURRENCY.
  @IsOptional()
  @IsString()
  currency?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CreateItemDto)
  items!: CreateItemDto[];
}
