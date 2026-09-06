import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { PrecinctQueryDto } from '../dto/precinct-query.dto';

describe('PrecinctQueryDto', () => {
  it('should allow empty object (all fields optional)', async () => {
    const dto = plainToInstance(PrecinctQueryDto, {});
    const errors = await validate(dto as object);
    expect(errors).toHaveLength(0);
  });

  it('should accept valid optional fields', async () => {
    const dto = plainToInstance(PrecinctQueryDto, {
      reg: 'NCR',
      prv: 'METRO MANILA',
      mun: 'MANILA',
      brgy: 'SAN ISIDRO',
      search: '0101',
      validation_status: 'NONE,PARTIAL',
      page: '1',
      limit: '20',
    });
    const errors = await validate(dto as object);
    expect(errors).toHaveLength(0);
  });

  it('should accept a comma-separated multi-select', async () => {
    const dto = plainToInstance(PrecinctQueryDto, {
      validation_status: 'NONE, WITH_ELECTRONIC ,NO_DATA',
    });
    expect(dto.validation_status).toEqual(['NONE', 'WITH_ELECTRONIC', 'NO_DATA']);
    const errors = await validate(dto as object);
    expect(errors).toHaveLength(0);
  });

  it('should reject invalid validation_status', async () => {
    const dto = plainToInstance(PrecinctQueryDto, { validation_status: 'Invalid' });
    const errors = await validate(dto as object);
    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe('validation_status');
  });

  it('should reject a list containing an invalid value', async () => {
    const dto = plainToInstance(PrecinctQueryDto, { validation_status: 'NONE,BOGUS' });
    const errors = await validate(dto as object);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('validation_status');
  });

  it('should accept a valid discrepancy filter', async () => {
    const dto = plainToInstance(PrecinctQueryDto, { discrepancy: 'YES' });
    const errors = await validate(dto as object);
    expect(errors).toHaveLength(0);
  });

  it('should reject an invalid discrepancy filter', async () => {
    const dto = plainToInstance(PrecinctQueryDto, { discrepancy: 'MAYBE' });
    const errors = await validate(dto as object);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('discrepancy');
  });

  it('should reject non-numeric page', async () => {
    const dto = plainToInstance(PrecinctQueryDto, { page: 'abc' });
    const errors = await validate(dto as object);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('page');
  });

  it('should reject non-numeric limit', async () => {
    const dto = plainToInstance(PrecinctQueryDto, { limit: 'xyz' });
    const errors = await validate(dto as object);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('limit');
  });

  it('should accept numeric strings for page and limit', async () => {
    const dto = plainToInstance(PrecinctQueryDto, { page: '10', limit: '100' });
    const errors = await validate(dto as object);
    expect(errors).toHaveLength(0);
  });
});
