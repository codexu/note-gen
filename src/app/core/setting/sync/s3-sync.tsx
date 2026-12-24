'use client';

import { useState } from 'react';
import { useSyncConnectionForm } from '@/hooks/use-sync-connection-form';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Eye, EyeOff, CheckCircle, XCircle, Loader2 } from 'lucide-react';
import { S3Config } from '@/types/sync';
import useSyncStore from '@/stores/sync';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { InputGroup, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { Item, ItemActions, ItemContent, ItemTitle } from '@/components/ui/item';

export function S3Sync() {
  const t = useTranslations();
  const connected = useSyncStore(state => state.s3Connected);

  const { config, handleConfigChange, isConnecting, testConnection, draft, failed } = useSyncConnectionForm<S3Config>('s3', {
    accessKeyId: '',
    secretAccessKey: '',
    region: 'us-east-1',
    bucket: '',
    endpoint: '',
    pathPrefix: '',
    customDomain: ''
  });

  const [showSecretKey, setShowSecretKey] = useState(false);
  const s3Connected = connected && !draft && !failed;
  const getStatusIcon = () => {
    if (isConnecting) {
      return <Loader2 className="size-4 animate-spin text-blue-500" />;
    }
    if (s3Connected) {
      return <CheckCircle className="size-4 text-green-500" />;
    }
    return <XCircle className="size-4 text-red-500" />;
  };

  const getStatusText = () => {
    if (failed) return t('initialSetup.sync.connectionFailed');
    if (draft && !isConnecting) return t('settings.sync.switchPlan.unsavedConnection');
    if (isConnecting) {
      return t('settings.sync.s3.connecting');
    }
    if (s3Connected) {
      return t('settings.sync.s3.connected');
    }
    return t('settings.sync.s3.disconnected');
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.sync.s3.title')}</CardTitle>
        <CardDescription>{t('settings.sync.s3.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Item variant="muted">
            <ItemContent>
              <ItemTitle>{t('settings.sync.s3.status')}</ItemTitle>
            </ItemContent>
            <ItemActions>
              {getStatusIcon()}
              <span className="text-sm">{getStatusText()}</span>
            </ItemActions>
          </Item>
          <Field>
            <FieldLabel htmlFor="sync-s3-access-key">{t('settings.sync.s3.accessKeyId')}</FieldLabel>
            <Input
              id="sync-s3-access-key"
              value={config.accessKeyId}
              onChange={(e) => handleConfigChange('accessKeyId', e.target.value)}
              placeholder={t('settings.sync.s3.accessKeyIdPlaceholder')}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="sync-s3-secret-key">{t('settings.sync.s3.secretAccessKey')}</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="sync-s3-secret-key"
                type={showSecretKey ? "text" : "password"}
                value={config.secretAccessKey}
                onChange={(e) => handleConfigChange('secretAccessKey', e.target.value)}
                placeholder={t('settings.sync.s3.secretAccessKeyPlaceholder')}
              />
              <InputGroupButton
                size="icon-xs"
                aria-label={showSecretKey ? 'Hide secret key' : 'Show secret key'}
                onClick={() => setShowSecretKey(!showSecretKey)}
              >
                {showSecretKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </InputGroupButton>
            </InputGroup>
          </Field>
          <Field>
            <FieldLabel htmlFor="sync-s3-region">{t('settings.sync.s3.region')}</FieldLabel>
            <Input id="sync-s3-region" value={config.region} onChange={(e) => handleConfigChange('region', e.target.value)} placeholder="us-east-1" />
          </Field>
          <Field>
            <FieldLabel htmlFor="sync-s3-bucket">{t('settings.sync.s3.bucket')}</FieldLabel>
            <Input id="sync-s3-bucket" value={config.bucket} onChange={(e) => handleConfigChange('bucket', e.target.value)} placeholder={t('settings.sync.s3.bucketPlaceholder')} />
          </Field>
          <Field>
            <FieldLabel htmlFor="sync-s3-endpoint">{t('settings.sync.s3.endpoint')}</FieldLabel>
            <Input id="sync-s3-endpoint" value={config.endpoint || ''} onChange={(e) => handleConfigChange('endpoint', e.target.value)} placeholder="https://s3.amazonaws.com" />
          </Field>
          <Field>
            <FieldLabel htmlFor="sync-s3-path-prefix">{t('settings.sync.s3.pathPrefix')}</FieldLabel>
            <Input id="sync-s3-path-prefix" value={config.pathPrefix || ''} onChange={(e) => handleConfigChange('pathPrefix', e.target.value)} placeholder={t('settings.sync.s3.pathPrefixPlaceholder')} />
            <FieldDescription>{t('settings.sync.s3.pathPrefixDesc')}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="sync-s3-custom-domain">{t('settings.sync.s3.customDomain')}</FieldLabel>
            <Input id="sync-s3-custom-domain" value={config.customDomain || ''} onChange={(e) => handleConfigChange('customDomain', e.target.value)} placeholder="https://cdn.example.com" />
          </Field>
        </FieldGroup>
      </CardContent>
      <CardFooter className="gap-2">
        <Button
          variant="outline"
          onClick={() => testConnection()}
          disabled={isConnecting || !config.accessKeyId || !config.secretAccessKey || !config.region || !config.bucket}
        >
          {isConnecting ? (
            <>
              <Loader2 data-icon="inline-start" className="animate-spin" />
              {t('settings.sync.s3.testing')}
            </>
          ) : (
            t(draft ? 'settings.sync.switchPlan.checkAndSave' : 'settings.sync.s3.testConnection')
          )}
        </Button>
      </CardFooter>
    </Card>
  );
}
