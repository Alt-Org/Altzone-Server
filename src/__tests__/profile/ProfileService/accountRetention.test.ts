import { envVars } from '../../../common/service/envHandler/envVars';
import { Environment as ServerEnvironment } from '../../../common/service/envHandler/enum/environment.enum';
import ProfileModule from '../modules/profile.module';
import { ProfileService } from '../../../profile/profile.service';
import { Profile } from '../../../profile/profile.schema';
import { Player } from '../../../player/schemas/player.schema';
import { ModelName } from '../../../common/enum/modelName.enum';
import mongoose from 'mongoose';

describe('ProfileService account retention', () => {
  let service: ProfileService;
  const profiles = ProfileModule.getProfileModel();
  const players = mongoose.model(ModelName.PLAYER) as mongoose.Model<Player>;
  const originalEnvironment = envVars.ENVIRONMENT;

  beforeEach(async () => {
    service = await ProfileModule.getProfileService();
    envVars.ENVIRONMENT = ServerEnvironment.PRODUCTION;
  });

  afterEach(async () => {
    envVars.ENVIRONMENT = originalEnvironment;
    await profiles.deleteMany({});
    await players.deleteMany({});
  });

  it('updates lastLoginAt and clears prior warning markers', async () => {
    const profile = await profiles.create({
      username: 'retention-user',
      password: 'x',
      accountDeletionWarning7DaysSentAt: new Date(),
    });
    const loggedInAt = new Date();

    const [, errors] = await service.updateLastLogin(
      profile._id.toString(),
      loggedInAt,
    );
    const updated = await profiles.findById(profile._id);

    expect(errors).toBeNull();
    expect(updated.lastLoginAt).toEqual(loggedInAt);
    expect(updated.accountDeletionWarning7DaysSentAt).toBeUndefined();
  });

  it('does not run account retention outside PRODUCTION', async () => {
    const deleteSpy = jest.spyOn(profiles, 'deleteOne');
    envVars.ENVIRONMENT = ServerEnvironment.TESTING_SESSION;

    await service.runAccountRetention();

    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('leaves legacy profiles without lastLoginAt untouched', async () => {
    const profile = await profiles.create({
      username: 'legacy-user',
      password: 'x',
    });

    await service.runAccountRetention(new Date('2027-01-01T00:00:00.000Z'));

    expect(await profiles.findById(profile._id)).not.toBeNull();
  });

  it('removes profiles inactive for over six months', async () => {
    const profile = await profiles.create({
      username: 'inactive-user',
      password: 'x',
      lastLoginAt: new Date('2025-01-01T00:00:00.000Z'),
    });

    await service.runAccountRetention(new Date('2026-01-02T00:00:00.000Z'));

    expect(await profiles.findById(profile._id)).toBeNull();
  });
});
