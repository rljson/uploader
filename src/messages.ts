// @license
// Copyright (c) rljson
//
// Use of this source code is governed by terms that can be
// found in the LICENSE file in the root of this package.

import { ValidationResult } from '@rljson/rljson';

// .............................................................................
/** Plain sentences for the errors of the validator, with a hint each. */
const sentences: Record<string, string> = {
  tableKeysNotLowerCamelCase:
    'Some table names are not written in lowerCamelCase. Rename the tables',
  columnNamesNotLowerCamelCase:
    'Some column names are not written in lowerCamelCase. Rename the columns',
  tableKeysDoNotStartWithANumber:
    'Some table names start with a number. Let them start with a letter',
  tableKeysDoNotEndWithRef:
    'Some table names end with "Ref". Choose names without it',
  hashesNotValid:
    'Some rows carry a hash that does not match their content. ' +
    'Remove the hashes or compute them again',
  dataNotFound: 'Some tables have no rows. Add rows or remove the tables',
  dataHasWrongType:
    'Some tables hold their rows in the wrong form. Put the rows into _data',
  tableCfgsReferencedTableKeyNotFound:
    'Some table definitions name a table that is not there. Add the table',
  columnsHaveWrongType:
    'Some columns hold values of the wrong type. Fix the values or the ' +
    'table definition',
  tableCfgReferencedNotFound:
    'Some tables point to a table definition that is not there. ' +
    'Add the definition to tableCfgs',
  columnConfigNotFound:
    'Some rows have fields the table definition does not know. ' +
    'Add the columns to the definition or remove the fields',
  dataDoesNotMatchColumnConfig:
    'Some rows do not match the columns of their table. ' +
    'Fix the rows or the table definition',
  tableTypesDoNotMatch:
    'Some tables have another type than their definition says. ' +
    'Make the types agree',
  rootOrHeadTableHasNoIdColumn:
    'Some root or head tables have no id column. Add the column "id"',
  rootOrHeadTableRowsHaveNoId:
    'Some rows of root or head tables have no id. Give every row an id',
  missingFields:
    'Some rows leave fields of their table empty. ' +
    'Give every column a value',
  charactersNotAllowed:
    'Some values hold control characters or broken Unicode. ' +
    'Remove these characters',
  tableCfgHasRootHeadSharedError:
    'Some table definitions combine isRoot, isHead and isShared in a way ' +
    'that is not allowed. Fix the flags',
  removeIsEmpty:
    'Some rows have an empty "remove". Leave "remove" out when nothing is ' +
    'removed',
  derivedRowChangesNothing:
    'Some rows have a base but add and remove nothing. Use the base instead',
  refsNotFound:
    'Some rows point to rows that are not in the data. Add the rows',
  treeChildNodesNotFound:
    'Some tree nodes name children that are not there. Add the children',
  treeDuplicateNodeIdsAsSibling:
    'Some tree nodes have siblings with the same id. Make the ids unique',
  treeIsNotParentButHasChildren:
    'Some tree nodes have children but are not marked as parents. ' +
    'Fix the nodes',
  layerBasesNotFound:
    'Some layers name a base layer that is not there. Add the base layer',
  layerSliceIdsGivenButNoTable:
    'Some layers name slice ids but no slice ids table. Add the table name',
  layerSliceIdsTableNotFound:
    'Some layers name a slice ids table that is not there. Add the table',
  layerSliceIdsRowNotFound:
    'Some layers name a slice ids row that is not there. Add the row',
  layerComponentTablesNotFound:
    'Some layers name a components table that is not there. Add the table',
  layerComponentAssignmentsNotFound:
    'Some layers assign components that are not there. Add the components',
  layerAssignmentsDoNotMatchSliceIds:
    'Some layers assign other slice ids than their slice ids row holds. ' +
    'Make them agree',
  cakeSliceIdsTableNotFound:
    'Some cakes name a slice ids table that is not there. Add the table',
  cakeSliceIdsNotFound:
    'Some cakes name a slice ids row that is not there. Add the row',
  cakeLayerTablesNotFound:
    'Some cakes name a layers table that is not there. Add the table',
  cakeLayersNotFound:
    'Some cakes name layers that are not there. Add the layers',
  cakeLayerSliceIdsDoNotMatch:
    'Some layers of a cake use other slice ids than the cake. ' +
    'Make them agree',
  buffetReferencedTablesNotFound:
    'Some buffets name tables that are not there. Add the tables',
  buffetReferencedItemsNotFound:
    'Some buffets name items that are not there. Add the items',
};

/** The most characters of the details quoted in one message. */
const maxDetails = 300;

// .............................................................................
/**
 * Turns a camel case key into words, for errors without a sentence.
 * @param key - The key, e.g. "someNewError".
 * @returns The words, e.g. "Some new error".
 */
const _words = (key: string): string => {
  const words = key.replace(/([A-Z])/g, ' $1').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

// .............................................................................
/**
 * Quotes the details of an error, shortened.
 * @param details - The details the validator gave.
 * @returns The quoted details.
 */
const _details = (details: unknown): string => {
  const text = JSON.stringify(details);
  return text.length > maxDetails ? `${text.slice(0, maxDetails)}…` : text;
};

// .............................................................................
/**
 * Turns the result of the validator into one plain sentence per error,
 * followed by the details that name the tables, rows and fields concerned.
 * @param result - The result of the validator.
 * @returns The sentences, empty when the data is valid.
 */
export const validationMessages = (result: ValidationResult): string[] => {
  const messages: string[] = [];
  for (const errors of Object.values(result)) {
    for (const [key, details] of Object.entries(errors)) {
      if (key === 'hasErrors') continue;
      const sentence = sentences[key] ?? _words(key);
      messages.push(`${sentence}. Details: ${_details(details)}`);
    }
  }
  return messages;
};
