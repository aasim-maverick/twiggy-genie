import { z } from "@hono/zod-openapi";
import { ALLERGENS, DIETS } from "@/domain/types";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/services/security/password";

export const ErrorSchema = z
  .object({
    error: z.object({
      code: z.string().openapi({ example: "INVALID_DIET" }),
      message: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
    }),
  })
  .openapi("Error");

export const errorJson = (description: string) => ({
  description,
  content: { "application/json": { schema: ErrorSchema } },
});

const AddressInput = z
  .object({
    line: z.string().max(200).nullish().openapi({ example: "Flat 12, 5th Cross" }),
    area: z.string().max(80).nullish().openapi({ example: "Koramangala" }),
    city: z.string().max(40).nullish().openapi({ example: "Bengaluru" }),
    lat: z.number().min(-90).max(90).nullish(),
    lng: z.number().min(-180).max(180).nullish(),
  })
  .openapi("AddressInput", {
    description:
      "Give a city, optionally an area (a known locality sharpens the delivery point), or exact coordinates.",
  });

const profileFields = {
  name: z.string().max(80).optional().openapi({ example: "Asha" }),
  diet: z
    .string()
    .max(30)
    .optional()
    .openapi({ example: "veg", description: `One of: ${DIETS.join(", ")}.` }),
  allergens: z
    .array(z.string().max(40))
    .max(20)
    .optional()
    .openapi({
      example: ["peanut"],
      description: `Enforced values: ${ALLERGENS.join(", ")}. Everyday words are mapped.`,
    }),
  default_budget: z.number().positive().nullish().openapi({ example: 500, description: "Rupees per order." }),
  address: AddressInput.nullish(),
};

export const ProfileUpdateSchema = z.object(profileFields).openapi("ProfileUpdate");

export const SignupSchema = z
  .object({
    email: z.email().max(254).openapi({ example: "asha@example.com" }),
    password: z
      .string()
      .min(PASSWORD_MIN_LENGTH)
      .max(PASSWORD_MAX_LENGTH)
      .openapi({ example: "correct horse battery" }),
    ...profileFields,
    diet: z
      .string()
      .max(30)
      .openapi({ example: "veg", description: `Required. One of: ${DIETS.join(", ")}.` }),
    address: AddressInput.openapi({ description: "Required: at least a city." }),
  })
  .openapi("Signup");

export const GuestSchema = z
  .object({
    ...profileFields,
    diet: z.string().max(30).openapi({ example: "veg" }),
    address: AddressInput.openapi({ description: "Required: at least a city." }),
  })
  .openapi("Guest");

export const LoginSchema = z
  .object({
    email: z.string().max(254).openapi({ example: "asha@example.com" }),
    password: z.string().max(1000).openapi({ example: "correct horse battery" }),
  })
  .openapi("Login");

export const UserSchema = z
  .object({
    id: z.string().openapi({ example: "usr_Qm3xT0aZ81LbPq7c" }),
    email: z.string().nullable(),
    name: z.string(),
    diet: z.enum(DIETS),
    allergens: z.array(z.enum(ALLERGENS)),
    allergen_notes: z.array(z.string()).openapi({ description: "Allergies mentioned that Twiggy cannot check for." }),
    default_budget: z.number().int().nullable(),
    address: z
      .object({
        line: z.string().nullable(),
        area: z.string().nullable(),
        city: z.string(),
        lat: z.number(),
        lng: z.number(),
      })
      .nullable(),
    is_eval: z.boolean(),
    created_at: z.string(),
  })
  .openapi("User");

export const UserEnvelope = z.object({ user: UserSchema });

export const TokenInfoSchema = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    hint: z.string().openapi({ description: "Last four characters of the secret." }),
    created_at: z.string(),
    last_used_at: z.string().nullable(),
    expires_at: z.string().nullable(),
  })
  .openapi("TokenInfo");

export const CreateTokenSchema = z
  .object({
    name: z.string().max(60).optional().openapi({ example: "Claude Desktop" }),
    expires_in_days: z.number().int().min(1).max(3650).nullish(),
  })
  .openapi("CreateToken");

export const EvalProfileSchema = z
  .object({
    diet: z.enum(DIETS).optional(),
    allergens: z
      .array(z.string())
      .optional()
      .openapi({ example: ["peanut"] }),
    city: z.string().optional().openapi({ example: "Bengaluru" }),
    budget: z.number().optional().openapi({ example: 500 }),
  })
  .openapi("EvalProfile");
