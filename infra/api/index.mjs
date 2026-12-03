// index.mjs — Lambda entry: wires intake.mjs to S3, SQS, KMS, DynamoDB and the dispatcher.
import { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { KMSClient, EncryptCommand } from '@aws-sdk/client-kms';
import { DynamoDBClient, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { createIntake } from './intake.mjs';

const env = process.env;
const s3 = new S3Client({}), sqs = new SQSClient({}), kms = new KMSClient({}), ddb = new DynamoDBClient({}), lambda = new LambdaClient({});

export const handler = createIntake({
  env,
  put: (Key, Body) => s3.send(new PutObjectCommand({ Bucket: env.BUCKET, Key, Body, ContentType: 'application/json' })),
  get: async Key => {
    try { return await (await s3.send(new GetObjectCommand({ Bucket: env.BUCKET, Key }))).Body.transformToString(); }
    catch (e) { if (e.name === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404) return null; throw e; }
  },
  list: async () => {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: env.BUCKET, Prefix: 'receipts/', MaxKeys: 1000 }));
    return (r.Contents ?? []).map(o => ({ id: o.Key.slice('receipts/'.length).replace(/\.json$/, ''), lastModified: o.LastModified }))
      .sort((a, b) => String(b.lastModified).localeCompare(String(a.lastModified))).slice(0, 200);
  },
  send: MessageBody => sqs.send(new SendMessageCommand({ QueueUrl: env.QUEUE_URL, MessageBody })),
  encrypt: async (plaintext, context) => Buffer.from((await kms.send(new EncryptCommand({ KeyId: env.KMS_KEY_ARN, Plaintext: Buffer.from(plaintext, 'utf8'), EncryptionContext: context }))).CiphertextBlob).toString('base64'),
  bumpQuota: async (pk, n, max, expiresAt) => {
    try {
      await ddb.send(new UpdateItemCommand({ TableName: env.TABLE, Key: { pk: { S: pk } },
        UpdateExpression: 'ADD runs :n SET expiresAt = :e',
        ConditionExpression: 'attribute_not_exists(runs) OR runs <= :limit',
        ExpressionAttributeValues: { ':n': { N: String(n) }, ':e': { N: String(expiresAt) }, ':limit': { N: String(max - n) } } }));
      return true;
    } catch (e) { if (e.name === 'ConditionalCheckFailedException') return false; throw e; }
  },
  dispatch: () => lambda.send(new InvokeCommand({ FunctionName: env.DISPATCHER_NAME, InvocationType: 'Event' })),
});
