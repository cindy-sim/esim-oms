import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaService } from './common/prisma/prisma.service';

describe('AppController', () => {
  let appController: AppController;
  const prismaService = {
    $queryRaw: jest.fn().mockResolvedValue([]),
  };

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        { provide: PrismaService, useValue: prismaService },
      ],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('root', () => {
    it('should return "Hello World!"', () => {
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  it('should report the database as connected after a successful query', async () => {
    await expect(appController.getHealth()).resolves.toEqual({
      status: 'ok',
      db: 'connected',
    });
    expect(prismaService.$queryRaw).toHaveBeenCalled();
  });
});
