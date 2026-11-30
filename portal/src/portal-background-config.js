export function projectPortalBackgroundConfig(config, piclist) {
  const name = piclist.picBed?.current || piclist.picBed?.uploader;
  const profile = piclist.picBed?.[name];
  if (!config.runtime?.externalWorkers || !profile?.bucketName || !profile.endpoint || !profile.urlPrefix ||
      !profile.accessKeyID || !profile.secretAccessKey) {
    throw new Error('Portal background configuration is incomplete');
  }
  const { bucketName, endpoint, region, urlPrefix, pathStyleAccess, accessKeyID, secretAccessKey } = profile;
  return {
    portal: {
      auth: { guestUsername: config.auth?.guestUsername },
      runtime: { externalWorkers: true },
      services: (config.services || []).map(({ id, title, description, icon, hidden, type, path, url }) =>
        ({ id, title, description, icon, hidden, type, path, ...(type === 'external' ? { url } : {}) }))
    },
    piclist: { picBed: { current: name, [name]: { bucketName, endpoint, region, urlPrefix, pathStyleAccess, accessKeyID, secretAccessKey } } }
  };
}
