import * as bcrypt from 'bcryptjs';
import { BadRequestException } from '@nestjs/common';
import { AuthService } from './auth.service';

describe('AuthService — forgot password (email OTP)', () => {
  let prisma: any;
  let mail: { send: jest.Mock };
  let service: AuthService;
  const user = { id: 7, phone: '0300', email: 'a.user@example.com', status: 'ACTIVE' };

  beforeEach(() => {
    prisma = {
      user: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn() },
      passwordResetOtp: {
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      refreshToken: { updateMany: jest.fn() },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    mail = { send: jest.fn().mockResolvedValue(true) };
    service = new AuthService(prisma, {} as any, mail as any);
  });

  it('sends a 6-digit code and stores only its hash', async () => {
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.passwordResetOtp.findFirst.mockResolvedValue(null);
    const res = await service.requestPasswordReset('0300');
    expect(res.success).toBe(true);
    const code = /is (\d{6})\./.exec(mail.send.mock.calls[0][2])![1];
    const stored = prisma.passwordResetOtp.create.mock.calls[0][0].data;
    expect(stored.otp_hash).not.toContain(code);
    expect(await bcrypt.compare(code, stored.otp_hash)).toBe(true);
  });

  it('gives the same generic answer for unknown users and sends nothing', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    const res = await service.requestPasswordReset('9999');
    expect(res.success).toBe(true);
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('does not send for accounts without an email', async () => {
    prisma.user.findUnique.mockResolvedValue({ ...user, email: null });
    await service.requestPasswordReset('0300');
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('honours the resend cooldown', async () => {
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.passwordResetOtp.findFirst.mockResolvedValue({ createdAt: new Date() });
    await service.requestPasswordReset('0300');
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('resets the password with a correct code, revokes sessions', async () => {
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.passwordResetOtp.findFirst.mockResolvedValue({
      id: 1, attempts: 0, expires_at: new Date(Date.now() + 60000), otp_hash: await bcrypt.hash('123456', 4),
    });
    const res = await service.resetPasswordWithOtp('0300', '123456', 'newpass1');
    expect(res.success).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({ where: { user_id: 7 }, data: { is_revoked: true } });
  });

  it('rejects a wrong code and counts the attempt', async () => {
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.passwordResetOtp.findFirst.mockResolvedValue({
      id: 1, attempts: 0, expires_at: new Date(Date.now() + 60000), otp_hash: await bcrypt.hash('123456', 4),
    });
    await expect(service.resetPasswordWithOtp('0300', '000000', 'newpass1')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.passwordResetOtp.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { attempts: { increment: 1 } } });
  });

  it('rejects expired codes and locked-out (5 attempts) codes', async () => {
    prisma.user.findUnique.mockResolvedValue(user);
    const hash = await bcrypt.hash('123456', 4);
    prisma.passwordResetOtp.findFirst.mockResolvedValueOnce({ id: 1, attempts: 0, expires_at: new Date(Date.now() - 1), otp_hash: hash });
    await expect(service.resetPasswordWithOtp('0300', '123456', 'newpass1')).rejects.toBeInstanceOf(BadRequestException);
    prisma.passwordResetOtp.findFirst.mockResolvedValueOnce({ id: 1, attempts: 5, expires_at: new Date(Date.now() + 60000), otp_hash: hash });
    await expect(service.resetPasswordWithOtp('0300', '123456', 'newpass1')).rejects.toBeInstanceOf(BadRequestException);
  });
});
