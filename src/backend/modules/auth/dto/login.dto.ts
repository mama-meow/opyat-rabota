import { Length } from 'class-validator';

export class LoginDto {
  @Length(3, 64)
  username!: string;

  @Length(1, 128)
  password!: string;
}
