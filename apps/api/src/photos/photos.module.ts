import { randomBytes } from "node:crypto";
import { Logger, Module } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { LocalStorageController } from "./local-storage.controller.js";
import { LocalStorage } from "./local-storage.js";
import { PhotosController } from "./photos.controller.js";
import { PhotosService } from "./photos.service.js";
import { STORAGE_PORT, STORAGE_SIGNING_SECRET } from "./storage.port.js";

/**
 * Photos. STORAGE_PORT is the seam: this module wires the local store; a hosted deployment provides another StoragePort implementation here
 * (S3-compatible: Cloudflare R2, Backblaze B2, Supabase Storage, MinIO). Nothing else in the API knows where bytes live.
 */
@Module({
  controllers: [PhotosController, LocalStorageController],
  providers: [
    PhotosService,
    {
      provide: STORAGE_SIGNING_SECRET,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): string => {
        if (config.STORAGE_SIGNING_SECRET) return config.STORAGE_SIGNING_SECRET;
        new Logger("Storage").warn("STORAGE_SIGNING_SECRET is not set: using a random key for this process (set it when running more than one instance)");
        return randomBytes(32).toString("base64url");
      },
    },
    {
      provide: STORAGE_PORT,
      inject: [APP_CONFIG, STORAGE_SIGNING_SECRET],
      useFactory: (config: AppConfig, secret: string) => new LocalStorage(config.STORAGE_LOCAL_DIR, secret),
    },
  ],
})
export class PhotosModule {}
