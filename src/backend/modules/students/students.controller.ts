import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ROLE_ADMIN, ROLE_COMMANDANT } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { StudentsService } from './students.service';
import { StudentDocumentsService } from './documents.service';
// Обычные (не type) импорты DTO: нужен emitDecoratorMetadata для design:paramtypes
import { ListStudentsQueryDto } from './dto/list-students.query';
import { CreateStudentDto } from './dto/create-student.dto';
import { UpdateStudentDto } from './dto/update-student.dto';
import { UploadStudentDocumentDto } from './dto/upload-document.dto';
import { FinancialHistoryQueryDto } from './dto/financial-history.query';

/**
 * Маршруты API §16.3 (этап Э4).
 * DELETE /students/:id отсутствует намеренно — реализация отложена (R-D-41).
 * Загрузка/удаление документов — только ADMIN (R-D-43).
 */
@Controller('students')
export class StudentsController {
  constructor(
    private readonly students: StudentsService,
    private readonly documents: StudentDocumentsService,
  ) {}

  @Get()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  list(@Query() query: ListStudentsQueryDto): ReturnType<StudentsService['list']> {
    return this.students.list(query);
  }

  @Post()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  create(
    @Body() dto: CreateStudentDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<StudentsService['create']> {
    return this.students.create(dto, actor);
  }

  @Get(':id')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  get(@Param('id', ParseUUIDPipe) id: string): ReturnType<StudentsService['get']> {
    return this.students.get(id);
  }

  @Patch(':id')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateStudentDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<StudentsService['update']> {
    return this.students.update(id, dto, actor);
  }

  @Post(':id/archive')
  @Roles(ROLE_ADMIN)
  @HttpCode(HttpStatus.OK)
  archive(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<StudentsService['archive']> {
    return this.students.archive(id, actor);
  }

  @Post(':id/restore')
  @Roles(ROLE_ADMIN)
  @HttpCode(HttpStatus.OK)
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<StudentsService['restore']> {
    return this.students.restore(id, actor);
  }

  @Get(':id/accommodations')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  listAccommodations(
    @Param('id', ParseUUIDPipe) id: string,
  ): ReturnType<StudentsService['listAccommodations']> {
    return this.students.listAccommodations(id);
  }

  @Get(':id/charges')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  listCharges(@Param('id', ParseUUIDPipe) id: string): ReturnType<StudentsService['listCharges']> {
    return this.students.listCharges(id);
  }

  @Get(':id/payments')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  listPayments(
    @Param('id', ParseUUIDPipe) id: string,
  ): ReturnType<StudentsService['listPayments']> {
    return this.students.listPayments(id);
  }

  @Get(':id/financial-history')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  financialHistory(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: FinancialHistoryQueryDto,
  ): ReturnType<StudentsService['financialHistory']> {
    return this.students.financialHistory(id, query.dateFrom, query.dateTo);
  }

  @Get(':id/documents')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  listDocuments(
    @Param('id', ParseUUIDPipe) id: string,
  ): ReturnType<StudentDocumentsService['list']> {
    return this.documents.list(id);
  }

  @Post(':id/documents')
  @Roles(ROLE_ADMIN)
  uploadDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UploadStudentDocumentDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<StudentDocumentsService['upload']> {
    return this.documents.upload(id, dto, actor);
  }

  @Delete(':id/documents/:docId')
  @Roles(ROLE_ADMIN)
  @HttpCode(HttpStatus.OK)
  deleteDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<StudentDocumentsService['remove']> {
    return this.documents.remove(id, docId, actor);
  }
}
