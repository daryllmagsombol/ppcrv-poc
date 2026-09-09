import { Test, TestingModule } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import { PIPES_METADATA } from '@nestjs/common/constants';
import { PrecinctController } from '../precinct.controller';
import { PrecinctService } from '../precinct.service';
import { PrecinctQueryDto } from '../dto/precinct-query.dto';

describe('PrecinctController', () => {
  let controller: PrecinctController;
  let service: { queryPrecincts: jest.Mock };

  beforeEach(async () => {
    service = {
      queryPrecincts: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PrecinctController],
      providers: [{ provide: PrecinctService, useValue: service }],
    }).compile();

    controller = module.get<PrecinctController>(PrecinctController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('getPrecincts delegates to service.queryPrecincts', async () => {
    const mockResponse = {
      rows: [{ acm_id: '01010001' }],
      total: 1,
      page: 1,
      limit: 50,
      totalPages: 1,
    };
    service.queryPrecincts.mockResolvedValue(mockResponse);

    const query = { reg: 'NCR' };
    const result = await controller.getPrecincts(query as any);

    expect(service.queryPrecincts).toHaveBeenCalledWith(query);
    expect(result).toEqual(mockResponse);
  });

  it('getPrecincts handles empty filters', async () => {
    const mockResponse = { rows: [], total: 0, page: 1, limit: 50, totalPages: 0 };
    service.queryPrecincts.mockResolvedValue(mockResponse);

    const result = await controller.getPrecincts({} as any);

    expect(service.queryPrecincts).toHaveBeenCalledWith({});
    expect(result).toEqual(mockResponse);
  });

  it('passes the transformed multi-value validation_status to the service', async () => {
    const pipes = Reflect.getMetadata(PIPES_METADATA, PrecinctController) as ValidationPipe[];
    const pipe = pipes.find(p => p instanceof ValidationPipe) as ValidationPipe;
    expect(pipe).toBeDefined();
    const dto = await pipe.transform({ validation_status: 'NONE,PARTIAL' }, { type: 'query', metatype: PrecinctQueryDto });
    expect(dto).toBeInstanceOf(PrecinctQueryDto);
    await controller.getPrecincts(dto);
    expect(service.queryPrecincts).toHaveBeenCalledWith(expect.objectContaining({ validation_status: ['NONE', 'PARTIAL'] }));
  });
});
