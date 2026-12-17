import { isImageMime } from '@atd/agent-contracts';
import { Button } from '@atd/ui/components/button';
import { useTranslation } from 'react-i18next';
import type { FileRef } from '../../client/agent/task-schema';
import type { VoiceFrame } from '../../client/voice-contract';
import { ImageLightbox } from '../agent/image-lightbox';

type Props = {
  context: string;
  files: readonly FileRef[];
  disabled: boolean;
  preview?: { frame: VoiceFrame; ready: (id: string) => void };
  accept?: (() => void) | null;
  remove: (id: string | null) => void;
};
export function VoiceAttachments({ context, files, disabled, accept, remove, preview }: Props) {
  const { t } = useTranslation('voice');
  return (
    <>
      {context && (
        <>
          <blockquote className="text-sm wrap-anywhere whitespace-pre-wrap">{context}</blockquote>
          <div className="flex gap-2">
            {accept && (
              <Button variant="outline" size="sm" disabled={disabled} onClick={accept}>
                {t('ask.add')}
              </Button>
            )}
            <Button variant="ghost" size="sm" disabled={disabled} onClick={() => remove(null)}>
              {t('remove')}
            </Button>
          </div>
        </>
      )}
      {preview && (
        <div key={preview.frame.id} className="flex flex-col items-start gap-1">
          <ImageLightbox
            preview={{ name: t('call.sharedImage'), jpegBase64: preview.frame.jpegBase64 }}
            onReady={() => preview.ready(preview.frame.id)}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            aria-label={t('ask.remove', { name: t('call.sharedImage') })}
            onClick={() => remove(preview.frame.id)}
          >
            {t('remove')}
          </Button>
        </div>
      )}
      {files.map((file, index) => (
        <div className="flex flex-col items-start gap-1" key={file.id + '-' + index}>
          {isImageMime(file.type) && <ImageLightbox file={file} variant="wide" />}
          <div className="flex w-full items-center gap-2">
            <span className="min-w-0 flex-1 text-xs wrap-anywhere">{file.name}</span>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              aria-label={t('ask.remove', { name: file.name })}
              onClick={() => remove(file.id)}
            >
              {t('remove')}
            </Button>
          </div>
        </div>
      ))}
    </>
  );
}
