import { Test, TestingModule } from '@nestjs/testing';
import { ErDashboardController } from '../er-dashboard.controller';
import { ErDashboardService } from '../er-dashboard.service';
import 'reflect-metadata';

describe('ErDashboardController', () => {
  let controller: ErDashboardController;
  let service: ErDashboardService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ErDashboardController],
      providers: [
        {
          provide: ErDashboardService,
          useValue: {
            getStats: jest.fn().mockResolvedValue({
              totalPrecincts: 100,
              electronicPrecincts: 80,
              completeScannedPrecincts: 60,
            }),
          },
        },
      ],
    }).compile();

    controller = module.get<ErDashboardController>(ErDashboardController);
    service = module.get<ErDashboardService>(ErDashboardService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('getStats passes the query through to the service', async () => {
    const query = { reg: 'BARMM', prv: 'TAWI-TAWI', mun: 'BONGAO' };
    const result = await controller.getStats(query);

    expect(result).toEqual({
      totalPrecincts: 100,
      electronicPrecincts: 80,
      completeScannedPrecincts: 60,
    });
    expect(service.getStats).toHaveBeenCalledWith(query);
  });

  it('class @Roles metadata includes VOLUNTEER and QA but not ADMIN', () => {
    const roles = Reflect.getMetadata('roles', ErDashboardController);
    expect(roles).toEqual(['VOLUNTEER', 'QA']);
  });
});
