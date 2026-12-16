import mqtt from 'mqtt';
import MQTTConnector from '../../../../../common/service/notificator/MQTTConnector';
import { Logger } from '@nestjs/common';

jest.mock('mqtt', () => ({
  connect: jest.fn(),
}));

jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

const topicToPublish = 'my-topic';
const payloadsToPublish = 'Some msg';

const mockClient = {
  publishAsync: jest.fn()
};

describe('MQTTConnector.publish() test suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (mqtt.connect as jest.Mock).mockReturnValue(mockClient);
  });

  it('Should call MqttClient.publishAsync() with valid arguments', async () => {
    mockClient.publishAsync.mockResolvedValue(undefined);

    const connector = MQTTConnector.getInstance();

    await connector.publish(topicToPublish, payloadsToPublish);

    expect(mockClient.publishAsync).toHaveBeenCalledWith(
      topicToPublish,
      payloadsToPublish,
    );
  });
  
  it('Should throw an error when publishing fails', async () => {
    mockClient.publishAsync.mockRejectedValue(new Error('Publishing failed'));

    const connector = MQTTConnector.getInstance();

    await expect(
      connector.publish(topicToPublish, payloadsToPublish),
    ).rejects.toThrow('Publishing failed');
  });
});
