import { Injectable } from '@nestjs/common';
import { ClientSession, Model, Types } from 'mongoose';
import { InjectModel } from '@nestjs/mongoose';
import { Profile, ProfileDocument } from './profile.schema';
import { RequestHelperService } from '../requestHelper/requestHelper.service';
import { IgnoreReferencesType } from '../common/type/ignoreReferences.type';
import { ModelName } from '../common/enum/modelName.enum';
import { PlayerService } from '../player/player.service';
import { AddBasicService } from '../common/base/decorator/AddBasicService.decorator';
import { BasicServiceDummyAbstract } from '../common/base/abstract/basicServiceDummy.abstract';
import { IBasicService } from '../common/base/interface/IBasicService';
import * as argon2 from 'argon2';
import { envVars } from '../common/service/envHandler/envVars';
import ServiceError from '../common/service/basicService/ServiceError';
import { SEReason } from '../common/service/basicService/SEReason';
import BasicService from '../common/service/basicService/BasicService';
import { CreateProfileDto } from './dto/createProfile.dto';
import { ProfileDto } from './dto/profile.dto';
import {
  IServiceReturn,
  TIServiceReadManyOptions,
  TIServiceReadOneOptions,
} from '../common/service/basicService/IService';
import { PasswordGenerator } from '../common/function/passwordGenerator';
import { ObjectId } from 'mongodb';
import { GuestProfileDto } from './dto/guestProfile.dto';
import { createHash } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { UpdateProfileDto } from './dto/updateProfile.dto';
import { RecoveryConstants } from './const/recoveryConst';
import { Environment as ServerEnvironment } from '../common/service/envHandler/enum/environment.enum';
import { Environment as GameEnvironment } from '../common/enum/environment.enum';
import { CreatePlayerDto } from '../player/dto/createPlayer.dto';
import { NotificationGroup } from '../common/service/notificator/enum/NotificationGroup.enum';
import { NotificationResource } from '../common/service/notificator/enum/NotificationResource.enum';
import { NotificationStatus } from '../common/service/notificator/enum/NotificationStatus.enum';
import { MqttNotificationType } from '../common/service/notificator/enum/MqttNotificationType.enum';
import NotificationSender from '../common/service/notificator/NotificationSender';

const DAY_MS = 24 * 60 * 60 * 1000;

function addCalendarMonths(date: Date, months: number): Date {
  const result = new Date(date);
  const day = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() + months);
  const lastDayOfTargetMonth = new Date(
    result.getFullYear(),
    result.getMonth() + 1,
    0,
  ).getDate();
  result.setDate(Math.min(day, lastDayOfTargetMonth));
  return result;
}

const ARGON2_CONFIG = {
  type: argon2.argon2id,
  memoryCost: parseInt(envVars.PSW_MEMORY),
  timeCost: parseInt(envVars.PSW_TIME),
  parallelism: parseInt(envVars.PSW_PARALLELISM),
};

@Injectable()
@AddBasicService()
export class ProfileService
  extends BasicServiceDummyAbstract<ProfileDocument>
  implements IBasicService<ProfileDocument>
{
  public constructor(
    @InjectModel(Profile.name) public readonly model: Model<Profile>,
    private readonly playerService: PlayerService,
    private readonly requestHelperService: RequestHelperService,
    private readonly passwordGenerator: PasswordGenerator,
    private readonly jwtService: JwtService,
  ) {
    super();
    this.refsInModel = [ModelName.PLAYER];
    this.modelName = ModelName.PROFILE;
    this.basicService = new BasicService(model);
  }

  public readonly refsInModel: ModelName[];
  public readonly modelName: ModelName;
  public readonly basicService: BasicService;

  async updateLastLogin(
    profileId: string,
    lastLoginAt = new Date(),
    session?: ClientSession,
  ) {
    return this.basicService.updateOne(
      {
        $set: { lastLoginAt },
        $unset: {
          accountDeletionWarning7DaysSentAt: 1,
          accountDeletionWarning1DaySentAt: 1,
        },
      },
      { filter: { _id: profileId }, session },
    );
  }

  async getAccountDeletionWarning(profileId: string) {
    const profile = await this.model
      .findById(profileId)
      .select(
        'lastLoginAt accountDeletionWarning7DaysSentAt accountDeletionWarning1DaySentAt',
      )
      .lean();
    if (!profile?.lastLoginAt) return undefined;

    const scheduledDeletionAt = addCalendarMonths(profile.lastLoginAt, 6);
    const now = new Date();
    const daysRemaining = Math.ceil(
      (scheduledDeletionAt.getTime() - now.getTime()) / DAY_MS,
    );
    if (
      daysRemaining > 7 ||
      (daysRemaining > 1 && !profile.accountDeletionWarning7DaysSentAt) ||
      (daysRemaining <= 1 && !profile.accountDeletionWarning1DaySentAt)
    )
      return undefined;
    return { scheduledDeletionAt, daysRemaining };
  }

  async runAccountRetention(now = new Date()): Promise<void> {
    if (envVars.ENVIRONMENT !== ServerEnvironment.PRODUCTION) return;

    const staleBefore = addCalendarMonths(now, -6);
    const candidates = await this.model
      .find({ lastLoginAt: { $exists: true, $lte: staleBefore } })
      .select('_id lastLoginAt')
      .lean();

    for (const profile of candidates) {
      const lastLoginAt = profile.lastLoginAt;
      if (!lastLoginAt) continue;
      const scheduledDeletionAt = addCalendarMonths(lastLoginAt, 6);
      const daysRemaining = Math.ceil(
        (scheduledDeletionAt.getTime() - now.getTime()) / DAY_MS,
      );

      if (daysRemaining <= 7 && daysRemaining > 0) {
        const warningField =
          daysRemaining > 1
            ? 'accountDeletionWarning7DaysSentAt'
            : 'accountDeletionWarning1DaySentAt';
        const sentAt = await this.model.findOneAndUpdate(
          {
            _id: profile._id,
            lastLoginAt,
            [warningField]: { $exists: false },
          },
          { $set: { [warningField]: now } },
          { returnDocument: 'before' },
        );
        if (sentAt) {
          NotificationSender.buildNotification()
            .addGroup(NotificationGroup.PLAYER, profile._id.toString())
            .addResource(NotificationResource.ACCOUNT, profile._id.toString())
            .send(NotificationStatus.NEW, {
              type: MqttNotificationType.ACCOUNT_DELETION_WARNING,
              payload: { scheduledDeletionAt, daysRemaining },
            });
        }
        continue;
      }

      if (daysRemaining > 0) continue;

      const session = await this.model.db.startSession();
      try {
        await session.withTransaction(async () => {
          const current = await this.model
            .findOne({ _id: profile._id, lastLoginAt })
            .session(session);
          if (!current) return;

          const deletion = await this.model.deleteOne(
            { _id: current._id, lastLoginAt },
            { session },
          );
          if (deletion.deletedCount === 0) return;

          await this.clearCollectionReferences(
            current._id as unknown as Types.ObjectId,
          );
        });
      } finally {
        await session.endSession();
      }
    }
  }

  /**
   * Read Profile from DB.
   *
   * Transforms SEReason NOT_FOUND Errors to VALIDATION Errors. Primarily used for Auth.
   *
   * Sign in should not reveal why it failed, hence the transformation.
   *
   * @param options - Options for reading Profile
   */
  async readOne(options: TIServiceReadOneOptions) {
    const [profile, errors] = await this.basicService.readOne(options);
    if (errors) {
      return [
        profile,
        errors.map((error) =>
          error.reason === SEReason.NOT_FOUND
            ? new ServiceError({
                reason: SEReason.VALIDATION,
                message: 'Credentials for that profile are incorrect',
              })
            : error,
        ),
      ];
    }

    return [profile, errors];
  }

  /**
   * This method serves as a replacement
   * for the deprecated readAll method from the BasicServiceDummyAbstract.
   * It should be renamed to readAll when the service is updated to the new way.
   *
   * @param options - Options for reading profiles.
   * @returns - An array of profiles if succeeded or an array of ServiceErrors if error occurred.
   */
  async getAll(options?: TIServiceReadManyOptions) {
    const optionsToApply = { ...(options || {}) };
    const refs = new Set(optionsToApply.includeRefs || []);
    this.refsInModel.forEach((ref) => refs.add(ref));
    optionsToApply.includeRefs = Array.from(refs);

    return this.basicService.readMany<ProfileDto>(optionsToApply);
  }

  /**
   * Creates a new Profile in DB with hashed password.
   *
   * @param profile - The Profile data to create.
   * @param session - Optional transaction session.
   * @returns  created Profile or an array of service errors if any occurred.
   */
  async createWithHashedPassword(
    profile: CreateProfileDto,
    session?: ClientSession,
  ): Promise<IServiceReturn<ProfileDto>> {
    const [hashedPassword, errors] = await this.hashPassword(profile.password);

    if (errors) return [null, errors];

    if (
      (profile.securityQuestion && !profile.securityAnswer) ||
      (!profile.securityQuestion && profile.securityAnswer)
    )
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.REQUIRED,
            message:
              'securityQuestion and securityAnswer are required together',
          }),
        ],
      ];

    if (profile.securityAnswer) {
      const [hashedAnswer, errors] = await this.hashPassword(
        profile.securityAnswer,
      );

      if (errors) return [null, errors];

      profile.securityAnswer = hashedAnswer;
    }

    const environment = profile.environment;

    if (environment === GameEnvironment.TEACHING_DEMO) {
      const expirationDate = new Date(Date.now() + 1000 * 60 * 60); // 1 hour
      const expiresAt = expirationDate;
      profile.expiresAt = expiresAt;
    }

    profile.environment = environment;

    return this.basicService.createOne<any, ProfileDto>(
      {
        ...profile,
        password: hashedPassword,
      },
      { session },
    );
  }

  /**
   * Creates a new username and hashed password, a new Profile and Player in the Database.
   *
   * @returns  with the new username and password.
   */
  async createGuestAccount(): Promise<IServiceReturn<GuestProfileDto>> {
    const password = this.passwordGenerator.generatePassword('fi');
    const prefix = 'Guest';
    const uniqueIdentifier = createHash('sha1')
      .update(new ObjectId().toHexString())
      .digest('hex')
      .slice(0, 8);
    const username = prefix + '-' + uniqueIdentifier;
    const isGuest = true;
    const environment = undefined; // I think we'll remove environment field in the future

    const [createdProfile, errors] = await this.createWithHashedPassword({
      username,
      password,
      isGuest: isGuest,
      ...(environment ? { environment } : {}),
    } as CreateProfileDto);

    if (errors) return [null, errors];

    try {
      await this.playerService.createOne({
        profile_id: createdProfile._id,
        name: username,
        uniqueIdentifier: username,
        backpackCapacity: 0,
        ...(createdProfile.environment
          ? { environment: createdProfile.environment }
          : {}),
      } as CreatePlayerDto);
    } catch (e) {
      await this.deleteOneById(createdProfile._id);
      throw e;
    }

    return [
      {
        username: username,
        password: password,
        environment,
      } as GuestProfileDto,
      null,
    ];
  }

  public clearCollectionReferences = async (
    _id: Types.ObjectId,
    _ignoreReferences?: IgnoreReferencesType,
  ): Promise<void> => {
    await this.playerService.deleteByCondition(
      { profile_id: _id },
      { isOne: true },
    );
  };

  /**
   * Hash the provided password
   * @param password password to hash
   * @return hashed password if everything is ok, or ServiceError if it could not be hashed
   */
  private async hashPassword(
    password: string,
  ): Promise<[string | null, ServiceError[] | null]> {
    try {
      const hashedPassword = await argon2.hash(password, ARGON2_CONFIG);
      return [hashedPassword, null];
    } catch (error) {
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.UNEXPECTED,
            message: 'Could not hash the provided password',
            additional: error,
          }),
        ],
      ];
    }
  }

  /**
   * Retrieves the logged user's profile, player, and clan information.
   *
   * @param profileId - The ID of the profile.
   * @param playerId - The ID of the player.
   * @returns An object containing the profile, player, and clan information or an ServiceError if the profile or player is not found.
   */
  async getLoggedUserInfo(
    profileId: string,
    playerId: string,
  ): Promise<IServiceReturn<ProfileDto>> {
    const [profile, profileReadingErrors] =
      await this.basicService.readOneById(profileId);

    if (profileReadingErrors) return [null, profileReadingErrors];

    const [player, playerReadingErrors] =
      await this.playerService.getPlayerById(playerId, {
        includeRefs: [ModelName.CLAN],
      });

    if (playerReadingErrors)
      return [null, playerReadingErrors as ServiceError[]];
    profile.Player = player;

    const hasSecurityQuestion: boolean = !!profile.securityQuestion;
    profile.hasSecurityQuestion = hasSecurityQuestion;

    return [profile, null];
  }

  /**
   * Get profile securityQuestion
   *
   * @param username - Profile username
   * @returns securityQuestion
   */
  async getSecurityQuestion(
    username: string,
  ): Promise<IServiceReturn<{ securityQuestion: string }>> {
    if (!username)
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.REQUIRED,
            message: 'Method param is required',
          }),
        ],
      ];

    const [profile, errors] = await this.basicService.readOne({
      filter: { username },
    });

    if (errors) return [null, errors];

    if (!profile || !profile.securityQuestion)
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.NOT_FOUND,
            message: 'Security question not available',
          }),
        ],
      ];

    return [{ securityQuestion: profile.securityQuestion }, null];
  }

  /**
   * Verify profile securityAnswer
   *
   * Verify answer against profile answer.
   *
   * @param username - Profile username
   * @param answer - Security answer
   * @returns If _true_, returns resetToken, else error
   */
  async verifySecurityAnswer(
    username: string,
    answer: string,
  ): Promise<IServiceReturn<{ resetToken: string }>> {
    if (!username || !answer) return this.handleVerifyFailure();

    const [profile, errors] = await this.basicService.readOne({
      filter: { username },
    });

    if (errors) return [null, errors];

    let updatedProfile: Profile = profile;
    let updateErrors: ServiceError[];
    const now = new Date();

    if (profile.recoveryLockedUntil && profile.recoveryLockedUntil <= now) {
      const update = {
        $set: {
          failedRecoveryAttempts: 0,
          recoveryLockedUntil: null,
        },
      };

      [updatedProfile, updateErrors] =
        await this.basicService.findByIdAndUpdate<Profile>(profile._id, update);

      if (updateErrors) return [null, updateErrors];
    }

    if (
      updatedProfile.recoveryLockedUntil &&
      updatedProfile.recoveryLockedUntil > now
    )
      return this.handleVerifyFailure();

    if (!updatedProfile.securityAnswer) return this.handleVerifyFailure();

    let isRight: boolean;
    try {
      isRight = await argon2.verify(updatedProfile.securityAnswer, answer);
    } catch (error) {
      return this.handleVerifyFailure();
    }

    if (!isRight) return this.handleFailedAttempt(updatedProfile._id);

    return this.handleSuccessfulAttempt(
      updatedProfile._id,
      updatedProfile.tokenVersion ?? 0,
    );
  }

  /**
   * Helper function for verifySecurityAnswer.
   *
   * Increments failedRecoveryAttempts, sets recoveryLockedUntil if count >= max attempts.
   *
   * @param _id - Profile _id
   * @returns error
   */
  private async handleFailedAttempt(
    _id: string,
  ): Promise<IServiceReturn<null>> {
    const [updatedProfile, errors] =
      await this.basicService.findByIdAndUpdate<Profile>(_id, {
        $inc: { failedRecoveryAttempts: 1 },
      });

    if (errors) return [null, errors];

    if (
      updatedProfile.failedRecoveryAttempts >= RecoveryConstants.maxAttempts
    ) {
      const update = {
        $set: {
          recoveryLockedUntil: new Date(
            Date.now() + RecoveryConstants.lockoutTime,
          ),
        },
      };

      const [, errors] = await this.basicService.updateOneById(
        updatedProfile._id,
        update,
      );

      if (errors) return [null, errors];
    }

    return this.handleVerifyFailure();
  }

  /**
   * Helper function for verifySecurityAnswer
   *
   * Sets failedRecoveryAttempts to 0 and recoveryLockedUntil to null. Generates resetToken.
   *
   * @param _id - Profile _id
   * @param tokenVersion - Profile tokenVersion, used in token validation
   * @returns resetToken
   */
  private async handleSuccessfulAttempt(
    _id: string,
    tokenVersion: number,
  ): Promise<IServiceReturn<{ resetToken: string }>> {
    const update = {
      $set: {
        failedRecoveryAttempts: 0,
        recoveryLockedUntil: null,
      },
    };

    const [, errors] = await this.basicService.updateOneById(_id, update);

    if (errors) return [null, errors];

    const payload = {
      _id,
      type: 'recovery',
      tokenVersion: tokenVersion,
    };

    const resetToken = {
      resetToken: await this.jwtService.signAsync(payload, {
        expiresIn: RecoveryConstants.tokenTime,
      }),
    };

    return [resetToken, null];
  }

  /**
   * Handle verification errors
   *
   * @returns error
   */
  private handleVerifyFailure(): IServiceReturn<null> {
    return [
      null,
      [
        new ServiceError({
          reason: SEReason.NOT_ALLOWED,
          message: 'Invalid username or answer',
        }),
      ],
    ];
  }

  /**
   * Reset profile password
   *
   * _id, type and tokenVersion are used to validate token
   *
   * @param resetToken - Token required to change password
   * @param newPassword - New password
   * @returns If successful, _true_, else errors
   */
  async resetPassword(
    resetToken: string,
    newPassword: string,
  ): Promise<IServiceReturn<boolean>> {
    if (!resetToken || !newPassword)
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.REQUIRED,
            message: 'Method params are required',
          }),
        ],
      ];

    let payload: { type: string; _id: string; tokenVersion: number };
    try {
      payload = await this.jwtService.verifyAsync(resetToken);
    } catch (error) {
      return this.handleTokenFailure();
    }

    const [profile, readErrors] = await this.basicService.readOneById(
      payload._id,
    );

    if (readErrors) return [null, readErrors];

    if (payload.type !== 'recovery') return this.handleTokenFailure();

    const profileVersion = profile.tokenVersion ?? 0;
    if (profileVersion !== payload.tokenVersion)
      return this.handleTokenFailure();

    const [hashedPassword, hashErrors] = await this.hashPassword(newPassword);

    if (hashErrors) return [null, hashErrors];

    const update = {
      $set: {
        password: hashedPassword,
        failedRecoveryAttempts: 0,
        recoveryLockedUntil: null,
      },
      $inc: {
        tokenVersion: 1,
      },
    };

    return this.basicService.updateOneById(payload._id, update);
  }

  private handleTokenFailure(): IServiceReturn<null> {
    return [
      null,
      [
        new ServiceError({
          reason: SEReason.NOT_ALLOWED,
          message: 'Invalid token',
        }),
      ],
    ];
  }

  /**
   * Update profile
   *
   * Replaces deprecated updateOneById
   *
   * @param _id - Id from accessToken.
   * @param profileToUpdate - Object with fields to update.
   * Note that securityQuestion and securityAnswer are required together.
   * @returns If successful, _true_, else error
   */
  async updateProfileById(
    _id: string,
    profileToUpdate: UpdateProfileDto,
  ): Promise<IServiceReturn<boolean>> {
    if (!_id || !profileToUpdate)
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.REQUIRED,
            message: 'Method params are required',
          }),
        ],
      ];

    const { username, password, securityQuestion, securityAnswer } =
      profileToUpdate;

    const update: { $set: Partial<UpdateProfileDto> } = { $set: {} };

    if (username) update.$set.username = username;

    if (password) {
      const [hashedPassword, errors] = await this.hashPassword(password);

      if (errors) return [null, errors];

      update.$set.password = hashedPassword;
    }

    if (
      (securityQuestion && !securityAnswer) ||
      (!securityQuestion && securityAnswer)
    )
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.REQUIRED,
            message:
              'securityQuestion and securityAsnwer are required together',
          }),
        ],
      ];

    if (securityQuestion && securityAnswer) {
      const [hashedAnswer, errors] = await this.hashPassword(securityAnswer);

      if (errors) return [null, errors];

      update.$set.securityQuestion = securityQuestion;
      update.$set.securityAnswer = hashedAnswer;
    }

    if (Object.keys(update.$set).length === 0)
      return [
        null,
        [
          new ServiceError({
            reason: SEReason.REQUIRED,
            message: 'No fields provided for update',
          }),
        ],
      ];

    return this.basicService.updateOneById(_id, update);
  }
}
